import { FastifyInstance } from 'fastify'
import { Role, type PriceProfile } from '@bms/shared'
import { requireRole } from '../lib/auth'
import { createResultDto, JvTraceStore } from '../domain/jv/jvResultDto'
import { calculateJvPreview, getJvPriceProviderVersion, getJvUiFormConfig, JvRequestError, serializeJvResult, type JvPreviewResult } from '../domain/jv/jvCalculationService'
import { resolveManagedPrice } from '../domain/jv/jvPriceCatalogStore'
import { PriceError, versionToken } from '../domain/jv/jvManagedPrices'

const MAX_PREVIEW_BODY_BYTES = 256 * 1024

export interface JvRouteOptions {
  executePreview?: (body: unknown, signal: AbortSignal) => Promise<JvPreviewResult>
  useManagedPrices?: boolean
}

export async function jvRoutes(app: FastifyInstance, { executePreview, useManagedPrices = false }: JvRouteOptions = {}) {
  const traces = new JvTraceStore()
  function resolve(body: unknown) {
    const request = body as { profile?: PriceProfile; priceSnapshotVersion?: unknown } | null
    if (!useManagedPrices || request?.profile !== 'COMPLETATION' && request?.profile !== 'RETAIL'
      || request.priceSnapshotVersion !== undefined && typeof request.priceSnapshotVersion !== 'string') return undefined
    return resolveManagedPrice(request.profile, request.priceSnapshotVersion, true)
  }
  app.get<{ Params: { handle: string }; Querystring: { position?: string; query?: string; offset?: string; limit?: string } }>(
    '/orders/results/:handle/trace', { preHandler: requireRole(Role.OWNER, Role.ADMIN) }, async (request, reply) => {
      const { position = '', query = '', offset = '0', limit = '100' } = request.query
      if (typeof position !== 'string' || typeof query !== 'string' || typeof offset !== 'string' || typeof limit !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(request.params.handle) || position.length > 100 || query.length > 100 || !/^\d{1,7}$/.test(offset) || !/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) return reply.status(400).send({error:{code:'INVALID_TRACE_QUERY',message:'Invalid trace page'}})
      const owner = (request.user as {id?: unknown}).id
      if (typeof owner !== 'string' || !owner) return reply.status(401).send({error:{code:'INVALID_IDENTITY',message:'Identity required'}})
      const page = traces.get(owner,request.params.handle,position,query,Number(offset),Number(limit))
      if (!page) return reply.status(404).send({error:{code:'TRACE_UNAVAILABLE',message:'Trace is unavailable or expired'}})
      reply.header('Cache-Control','no-store')
      return page
    },
  )
  app.get<{ Querystring: { profile?: string } }>(
    '/orders/form-config', { preHandler: requireRole(Role.OWNER, Role.ADMIN) }, async (request, reply) => {
      try {
        const config = getJvUiFormConfig(request.query.profile)
        if (!useManagedPrices) return config
        const basePriceSnapshotVersion = getJvPriceProviderVersion(config.profile)
        const managed = await resolveManagedPrice(config.profile, undefined, true)
        reply.header('Cache-Control', 'no-store')
        return { ...config, basePriceSnapshotVersion, priceSnapshotVersion: managed ? versionToken(managed.id) : basePriceSnapshotVersion }
      }
      catch (error) {
        if (error instanceof PriceError) return reply.code(error.status).send({ error: { code: error.code, message: error.message } })
        if (error instanceof JvRequestError) return reply.status(error.statusCode).send({ error: { code: error.code, message: error.message, issues: error.issues, correlationId: request.id } })
        request.log.error({ correlationId: request.id }, 'JV form configuration failed')
        return reply.status(500).send({ error: { code: 'JV_CONFIG_FAILED', message: 'Form configuration could not be loaded', correlationId: request.id } })
      }
    },
  )
  app.post<{ Body: unknown }>(
    '/orders/calculate-preview-v1',
    { preHandler: requireRole(Role.OWNER, Role.ADMIN), bodyLimit: MAX_PREVIEW_BODY_BYTES },
    async (request, reply) => {
      try {
        const owner = (request.user as {id?: unknown}).id
        if (typeof owner !== 'string' || !owner) return reply.status(401).send({error:{code:'INVALID_IDENTITY',message:'Identity required'}})
        const run = async () => {
          const price = await resolve(request.body)
          if (!executePreview || price) return calculateJvPreview(request.body, price)
          const abort = new AbortController()
          const disconnect = () => abort.abort()
          reply.raw.once('close', disconnect)
          try { return await executePreview(request.body, abort.signal) }
          finally { reply.raw.off('close', disconnect) }
        }
        const result = await run()
        const dto = createResultDto(result)
        const traceHandle = traces.put(owner,result)
        reply.header('Cache-Control','no-store')
        return reply.status(200).send({...dto,traceHandle})
      } catch (error) {
        if (reply.raw.destroyed) return
        if (error instanceof PriceError) return reply.code(error.status).send({ error: { code: error.code, message: error.message } })
        if (error instanceof JvRequestError && error.statusCode === 503) reply.header('Retry-After', '2')
        if (error instanceof JvRequestError) return reply.status(error.statusCode).send({error:{code:error.code,message:error.message,issues:error.issues,correlationId:request.id}})
        request.log.error({correlationId:request.id,errorType:error instanceof Error ? error.name : 'unknown'},'JV preview calculation failed')
        return reply.status(500).send({error:{code:'JV_CALCULATION_FAILED',message:'Calculation could not be completed',correlationId:request.id}})
      }
    },
  )
  app.post<{ Body: unknown }>(
    '/orders/calculate-preview',
    { preHandler: requireRole(Role.OWNER, Role.ADMIN), bodyLimit: MAX_PREVIEW_BODY_BYTES },
    async (request, reply) => {
      try {
        const result = calculateJvPreview(request.body, await resolve(request.body))
        return reply.status(200).send(serializeJvResult(result))
      } catch (error) {
        if (error instanceof PriceError) return reply.code(error.status).send({ error: { code: error.code, message: error.message } })
        if (error instanceof JvRequestError) {
          return reply.status(error.statusCode).send({
            error: { code: error.code, message: error.message, issues: error.issues, correlationId: request.id },
          })
        }
        request.log.error({ correlationId: request.id, errorType: error instanceof Error ? error.name : 'unknown' }, 'JV preview calculation failed')
        return reply.status(500).send({ error: { code: 'JV_CALCULATION_FAILED', message: 'Calculation could not be completed', correlationId: request.id } })
      }
    },
  )
}
