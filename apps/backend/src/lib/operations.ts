import { STATUS_CODES } from 'node:http'
import type { FastifyInstance, FastifyReply } from 'fastify'

const unavailable = new Set(['P1001', 'P1002', 'P1017', 'P2024'])

export function registerOperations(app: FastifyInstance, probeDatabase: () => Promise<unknown>) {
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id)
  })
  app.addHook('onResponse', async (request, reply) => {
    request.log.info({
      method: request.method, route: request.routeOptions.url, statusCode: reply.statusCode,
      elapsedMs: reply.elapsedTime,
    }, 'request completed')
  })
  app.setErrorHandler((error, request, reply) => {
    const status = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
    if (error instanceof Error && typeof status === 'number' && status >= 400 && status < 500) {
      return reply.code(status).send({ statusCode: status, error: STATUS_CODES[status], message: error.message, ...(code ? { code } : {}) })
    }
    // Prisma can wrap initialization failures without preserving their prototype.
    const initializationFailed = error instanceof Error && error.name === 'PrismaClientInitializationError'
    const databaseCode = initializationFailed && 'errorCode' in error && typeof error.errorCode === 'string'
      ? error.errorCode : code
    const databaseUnavailable = initializationFailed || (!!databaseCode && unavailable.has(databaseCode))
    const errorCode = databaseUnavailable ? 'DATABASE_UNAVAILABLE' : 'INTERNAL_ERROR'
    request.log.error({
      errorCode, route: request.routeOptions.url, errorType: error instanceof Error ? error.name : 'unknown',
      ...(databaseCode && /^P\d{4}$/.test(databaseCode) ? { databaseCode } : {}),
    }, 'request failed')
    return reply.code(databaseUnavailable ? 503 : 500).send({
      error: { code: errorCode, message: databaseUnavailable ? 'База данных временно недоступна' : 'Не удалось обработать запрос', correlationId: request.id },
    })
  })

  let pending: Promise<boolean> | undefined
  function databaseReady() {
    if (!pending) {
      pending = Promise.resolve().then(probeDatabase).then(() => true, () => false)
        .finally(() => { pending = undefined })
    }
    return pending
  }

  app.get('/health/live', async (_request, reply) => {
    return reply.header('Cache-Control', 'no-store').send({ status: 'ok' })
  })
  app.get('/health/ready', async (_request, reply) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const currentProbe = databaseReady()
      const timeout = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 1000) })
      const ready = await Promise.race([currentProbe, timeout])
      return reply.header('Cache-Control', 'no-store').code(ready ? 200 : 503)
        .send({ status: ready ? 'ready' : 'unavailable' })
    } finally { clearTimeout(timer) }
  })
}

export function hardenUploadResponse(reply: FastifyReply) {
  const type = String(reply.getHeader('Content-Type') ?? '').split(';')[0].toLowerCase()
  reply.header('X-Content-Type-Options', 'nosniff')
  if (['text/html', 'application/xhtml+xml', 'image/svg+xml', 'application/xml', 'text/xml', 'text/javascript', 'application/javascript'].includes(type)) {
    reply.header('Content-Security-Policy', "sandbox; default-src 'none'")
    reply.header('Content-Disposition', 'attachment')
  }
}
