import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { Role, type PriceProfile } from '@bms/shared'
import { requireRole } from '../lib/auth'
import { prisma } from '../lib/prisma'
import { getBaselineLinePrices, getJvPriceProviderVersion } from '../domain/jv/jvCalculationService'
import { decimalPrice, isEditableSku, PriceError, PROFILES, validateEntries } from '../domain/jv/jvManagedPrices'
import { activatePrice, activeVersion, createPriceDraft, getImpact, publicVersion,
  rowsWithComparison, transitionPrice, updatePrices, versionById } from '../domain/jv/jvPriceCatalogStore'
import { inspectPriceWorkbook, MAX_PRICE_UPLOAD, previewPriceImport } from '../domain/jv/jvPriceImport'

const managers = requireRole(Role.OWNER, Role.ADMIN)
const ownerOnly = requireRole(Role.OWNER)
const UUID = z.uuid()
const reason = z.string().trim().min(1).max(500)
const revision = z.number().int().positive().max(2147483647)
const rowOffset = z.coerce.number().int().min(0).max(100_000).default(0)
const column = z.string().regex(/^[A-Z]{1,3}$/)
const columns = z.object({
  sku: column, cost: column, name: column.optional(), unit: column.optional(),
  currency: column.optional(), category: column.optional(), sale: column.optional(),
}).strict().refine(value => new Set(Object.values(value)).size === Object.keys(value).length)
const mappingForm = z.object({ sheet: z.string().min(1).max(100), headerRow: z.coerce.number().int().min(1).max(5000),
  mapping: z.string().max(500), revision: z.coerce.number().int().positive(), reason: reason.optional(),
}).strict()

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input)
  if (!parsed.success) throw new PriceError(400, 'INVALID_CATALOG_REQUEST', 'Проверьте параметры запроса прайса.')
  return parsed.data
}

type ProfileParams = { profile: string }
type VersionParams = ProfileParams & { version: string }
const profileOf = (request: FastifyRequest<{ Params: ProfileParams }>) => parse(z.enum(PROFILES), request.params.profile)
const versionOf = (request: FastifyRequest<{ Params: VersionParams }>) =>
  request.params.version === 'baseline' ? null : parse(UUID, request.params.version)

async function upload(request: FastifyRequest) {
  const part = await request.file({ limits: { fileSize: MAX_PRICE_UPLOAD, files: 1, parts: 1 } })
  if (!part || !/\.(xlsx|xlsm)$/i.test(part.filename)) {
    throw new PriceError(422, 'INVALID_WORKBOOK', 'Выберите файл .xlsx или .xlsm.')
  }
  const buffer = await part.toBuffer()
  if (part.file.truncated) throw new PriceError(422, 'WORKBOOK_TOO_LARGE', 'Файл превышает лимит 4 МиБ.')
  return buffer
}

export async function jvPriceCatalogRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store') })
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PriceError) return reply.code(error.status).send({ error: { code: error.code, message: error.message } })
    throw error
  })

  app.get('/', { preHandler: managers }, async () => Promise.all(PROFILES.map(async profile => {
    const active = await activeVersion(profile)
    return {
      profile, name: 'Профили и комплектующие JV-Line', positions: getBaselineLinePrices(profile).entries.length,
      baselineToken: getJvPriceProviderVersion(profile), active: active ? publicVersion(active) : null,
    }
  })))

  app.get<{ Params: ProfileParams }>('/:profile/versions', { preHandler: managers }, async request => {
    const profile = profileOf(request)
    const { offset } = parse(z.object({ offset: rowOffset }).strict(), request.query)
    const [active, versions] = await Promise.all([activeVersion(profile), prisma.jvPriceVersion.findMany({
      where: { profile }, orderBy: { number: 'desc' }, skip: offset, take: 51,
      include: { _count: { select: { events: { where: { action: 'ACTIVATE' } } } } },
    })])
    return { baselineToken: getJvPriceProviderVersion(profile), activeVersionId: active?.id ?? null,
      nextOffset: versions.length > 50 ? offset + 50 : null,
      versions: versions.slice(0, 50).map(({ _count, ...row }) => ({
        ...publicVersion(row), status: active?.id === row.id ? 'ACTIVE' : _count.events ? 'SUPERSEDED' : row.state,
      })) }
  })

  app.post<{ Params: ProfileParams }>('/:profile/versions', { preHandler: managers, bodyLimit: 4096 }, async (request, reply) => {
    const profile = profileOf(request)
    const body = parse(z.object({ comment: reason, requestId: UUID }).strict(), request.body)
    return reply.code(201).send(await createPriceDraft(profile, body.comment, request.user!.id, body.requestId))
  })

  app.get<{ Params: VersionParams }>('/:profile/versions/:version/rows', { preHandler: managers }, async request => {
    const profile = profileOf(request), id = versionOf(request)
    const query = parse(z.object({ q: z.string().trim().max(100).default(''),
      category: z.enum(['material', 'component', 'consumable']).optional(), changed: z.enum(['1', '0']).optional(),
      sort: z.enum(['sku', 'name', 'category']).default('sku'), offset: rowOffset,
    }).strict(), request.query)
    const [selected, version] = await Promise.all([rowsWithComparison(profile, id), id ? versionById(profile, id) : null])
    const rows = selected.filter(row =>
      (!query.category || row.category === query.category) && (query.changed !== '1' || row.changed)
      && [row.sku, row.name, row.category].some(value => value.toLocaleLowerCase('ru').includes(query.q.toLocaleLowerCase('ru'))))
      .sort((a, b) => a[query.sort].localeCompare(b[query.sort], 'ru') || a.sku.localeCompare(b.sku))
    const meta = version ? publicVersion(version) : null
    return { version: meta, rows: rows.slice(query.offset, query.offset + 25), total: rows.length }
  })

  app.get<{ Params: ProfileParams & { sku: string } }>('/:profile/items/:sku/history', { preHandler: managers }, async request => {
    const profile = profileOf(request)
    const sku = parse(z.string().regex(/^[A-Z\d][A-Z\d-]{1,31}$/), request.params.sku)
    const { offset } = parse(z.object({ offset: rowOffset }).strict(), request.query)
    if (!getBaselineLinePrices(profile).entries.some(row => row.sku === sku)) throw new PriceError(404, 'SKU_NOT_FOUND', 'Артикул не найден.')
    return events(profile, offset, sku)
  })

  app.get<{ Params: ProfileParams }>('/:profile/events', { preHandler: managers }, async request => {
    const { offset } = parse(z.object({ offset: rowOffset }).strict(), request.query)
    return events(profileOf(request), offset)
  })

  app.patch<{ Params: VersionParams }>('/:profile/versions/:version/rows', { preHandler: managers, bodyLimit: 4096 }, async request => {
    const profile = profileOf(request), id = parse(UUID, request.params.version)
    const body = parse(z.object({ revision, reason, sku: z.string().max(32), value: z.string().max(40) }).strict(), request.body)
    if (!isEditableSku(body.sku)) throw new PriceError(422, 'SKU_READ_ONLY', 'Артикул недоступен для изменения.')
    return updatePrices(profile, id, body.revision, { [body.sku]: { value: decimalPrice(body.value), source: 'MANUAL' } },
      body.reason, request.user!.id)
  })

  for (const action of ['SUBMIT', 'RETURN', 'APPROVE'] as const) {
    app.post<{ Params: VersionParams }>('/:profile/versions/:version/' + action.toLowerCase(), {
      preHandler: action === 'SUBMIT' ? managers : ownerOnly, bodyLimit: 4096,
    }, async request => {
      const body = parse(z.object({ revision, reason }).strict(), request.body)
      return transitionPrice(profileOf(request), parse(UUID, request.params.version), body.revision, action, body.reason, request.user!.id)
    })
  }

  app.get<{ Params: VersionParams }>('/:profile/versions/:version/impact', { preHandler: managers },
    request => getImpact(profileOf(request), versionOf(request)))

  app.post<{ Params: VersionParams }>('/:profile/versions/:version/activate', { preHandler: ownerOnly, bodyLimit: 4096 }, async request => {
    const body = parse(z.object({ expected: UUID.nullable(), reason }).strict(), request.body)
    return activatePrice(profileOf(request), versionOf(request), body.expected, body.reason, request.user!.id)
  })

  let importing = 0
  async function bounded<T>(run: () => Promise<T>) {
    if (importing >= 2) throw new PriceError(503, 'IMPORT_BUSY', 'Дождитесь завершения текущего импорта.')
    importing++
    try { return await run() } finally { importing-- }
  }

  app.post('/import/inspect', { preHandler: managers }, request => bounded(async () => {
    const query = parse(z.object({ sheet: z.string().min(1).max(100).optional() }).strict(), request.query)
    const { rows: _rows, ...metadata } = await inspectPriceWorkbook(await upload(request), query.sheet)
    return metadata
  }))

  for (const operation of ['preview', 'apply'] as const) {
    app.post<{ Params: VersionParams }>('/:profile/versions/:version/import/' + operation, { preHandler: managers },
      request => bounded(async () => {
        const profile = profileOf(request), id = parse(UUID, request.params.version)
        const query = parse(mappingForm, request.query)
        let mapping: unknown
        try { mapping = JSON.parse(query.mapping) } catch { throw new PriceError(400, 'INVALID_COLUMNS', 'Проверьте сопоставление колонок.') }
        const version = await versionById(profile, id)
        if (version.state !== 'DRAFT') throw new PriceError(409, 'PRICE_STATE_CONFLICT', 'Импорт доступен только в черновике.')
        if (operation === 'preview' && version.revision !== query.revision) {
          throw new PriceError(409, 'PRICE_REVISION_CONFLICT', 'Прайс изменился. Откройте свежую версию.')
        }
        const { patch, importKey, ...report } = await previewPriceImport(await upload(request), profile,
          validateEntries(version.entries), query.sheet, query.headerRow, parse(columns, mapping))
        if (operation === 'preview') return report
        if (!report.valid) throw new PriceError(422, 'IMPORT_NOT_VALIDATED', 'Исправьте ошибки предпросмотра.')
        return updatePrices(profile, id, query.revision, patch, parse(reason, query.reason), request.user!.id, importKey)
      }))
  }
}

async function events(profile: PriceProfile, offset: number, sku?: string) {
  const rows = await prisma.jvPriceEvent.findMany({ where: { profile, ...(sku ? { sku } : { sku: null }) },
    orderBy: { id: 'desc' }, skip: offset, take: 51, include: { version: { select: { number: true } } } })
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(row => row.actorId))] } },
    select: { id: true, firstName: true, lastName: true } })
  const names = new Map(people.map(person => [person.id, [person.firstName, person.lastName].filter(Boolean).join(' ')]))
  return { nextOffset: rows.length > 50 ? offset + 50 : null,
    rows: rows.slice(0, 50).map(row => ({ ...row, id: String(row.id), actor: names.get(row.actorId) ?? row.actorId })) }
}
