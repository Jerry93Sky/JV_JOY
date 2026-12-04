import { Prisma, type JvPriceVersion } from '@prisma/client'
import type { PriceProfile } from '@bms/shared'
import { prisma } from '../../lib/prisma'
import { calculateJvPreview, getBaselineLinePrices, getJvPriceProviderVersion, getJvUiFormConfig } from './jvCalculationService'
import {
  catalogRows, priceDifference, priceDigest, PRICE_FORMAT, PriceError, priceToken, validateEntries, versionToken,
  type ManagedPrice, type PriceEntries, type PriceEntry,
} from './jvManagedPrices'

type Db = Prisma.TransactionClient
export function publicVersion(version: JvPriceVersion) {
  const { entries: _entries, ...metadata } = version
  return { ...metadata, token: versionToken(version.id) }
}

function missingVersion(): never {
  throw new PriceError(404, 'PRICE_VERSION_NOT_FOUND', 'Версия прайса не найдена в этом профиле.')
}

export async function activeVersion(profile: PriceProfile, db: Db = prisma) {
  const pointer = await db.jvPriceCatalog.findUnique({ where: { profile }, include: { activeVersion: true } })
  if (!pointer) throw new PriceError(503, 'CATALOG_UNAVAILABLE', 'Каталог недоступен.')
  return pointer.activeVersion
}

export async function versionById(profile: PriceProfile, id: string, db: Db = prisma) {
  return await db.jvPriceVersion.findUnique({ where: { profile_id: { profile, id } } }) ?? missingVersion()
}

function checkedPrice(version: JvPriceVersion, profile: PriceProfile): ManagedPrice {
  const entries = validateEntries(version.entries)
  if (version.formatVersion !== PRICE_FORMAT || version.baseProvider !== getJvPriceProviderVersion(profile)
    || version.contentSha256 !== priceDigest(profile, version.baseProvider, entries)) {
    throw new PriceError(503, 'CATALOG_INTEGRITY_FAILED', 'Целостность версии прайса не подтверждена.')
  }
  return { id: version.id, profile, entries, contentSha256: version.contentSha256 }
}

export async function resolveManagedPrice(profile: PriceProfile, token: string | undefined, useActive: boolean) {
  if (token === getJvPriceProviderVersion(profile) || (!token && !useActive)) return undefined
  if (token && !priceToken.test(token)) {
    throw new PriceError(409, 'PRICE_PROFILE_MISMATCH', 'Выбранный прайс не соответствует ценовому профилю.')
  }
  const version = token ? await versionById(profile, token.slice('JV-PRICE-'.length)) : await activeVersion(profile)
  if (!version) return undefined
  if (version.state !== 'APPROVED') throw new PriceError(409, 'PRICE_NOT_APPROVED', 'Для расчёта нужен утверждённый прайс.')
  return checkedPrice(version, profile)
}

async function locked<T>(profile: PriceProfile, run: (db: Db) => Promise<T>) {
  return prisma.$transaction(async db => {
    const rows = await db.$queryRaw`SELECT profile FROM "JvPriceCatalog" WHERE profile = ${profile} FOR UPDATE` as unknown[]
    if (!rows.length) throw new PriceError(503, 'CATALOG_UNAVAILABLE', 'Каталог недоступен.')
    return run(db)
  })
}

export async function createPriceDraft(profile: PriceProfile, comment: string, actorId: string, id: string) {
  return locked(profile, async db => {
    const existing = await db.jvPriceVersion.findUnique({ where: { id } })
    if (existing) {
      if (existing.profile !== profile || existing.authorId !== actorId || existing.comment !== comment) {
        throw new PriceError(409, 'DUPLICATE_REQUEST', 'Идентификатор запроса уже использован.')
      }
      return publicVersion(existing)
    }
    const base = await activeVersion(profile, db)
    const last = await db.jvPriceVersion.findFirst({ where: { profile }, orderBy: { number: 'desc' }, select: { number: true } })
    const entries = base ? checkedPrice(base, profile).entries : {}
    const baseProvider = getJvPriceProviderVersion(profile)
    const version = await db.jvPriceVersion.create({ data: {
      id, profile, number: (last?.number ?? 1) + 1, previousVersionId: base?.id, entries: entries as unknown as Prisma.InputJsonValue,
      baseProvider, contentSha256: priceDigest(profile, baseProvider, entries), comment, authorId: actorId,
    } })
    await db.jvPriceEvent.create({ data: { profile, versionId: id, actorId, action: 'CREATE', reason: comment } })
    return publicVersion(version)
  }).catch((error: unknown) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new PriceError(409, 'DUPLICATE_REQUEST', 'Идентификатор запроса уже использован.')
    }
    throw error
  })
}

function assertRevision(version: JvPriceVersion, revision: number) {
  if (version.revision !== revision) throw new PriceError(409, 'PRICE_REVISION_CONFLICT', 'Прайс изменился. Откройте свежую версию.')
}
function assertState(version: JvPriceVersion, state: string) {
  if (version.state !== state) throw new PriceError(409, 'PRICE_STATE_CONFLICT', 'Действие недоступно для этого статуса.')
}

export async function updatePrices(profile: PriceProfile, id: string, revision: number, patch: PriceEntries,
  reason: string, actorId: string, importKey?: string) {
  return locked(profile, async db => {
    const version = await versionById(profile, id, db)
    assertState(version, 'DRAFT')
    if (importKey && revision + 1 === version.revision && !Object.keys(patch).length
      && await db.jvPriceEvent.findFirst({ where: { versionId: id, action: 'IMPORT', sourceSha256: importKey } })) {
      return publicVersion(version)
    }
    assertRevision(version, revision)
    const current = checkedPrice(version, profile).entries
    const next = { ...current }
    const changes: Prisma.JvPriceEventCreateManyInput[] = []
    for (const [sku, entry] of Object.entries(patch)) {
      const previous = current[sku]?.value ?? getBaselineLinePrices(profile).entries.find(row => row.sku === sku)?.value
      if (entry.value === previous) continue
      next[sku] = { ...entry, changedAt: new Date().toISOString() }
      changes.push({ versionId: id, profile, sku, previousValue: previous, value: entry.value,
        action: entry.source, actorId, reason, sourceSha256: entry.sourceSha256 })
    }
    if (!changes.length) return publicVersion(version)
    if (importKey) changes.push({ versionId: id, profile, actorId, action: 'IMPORT', reason, sourceSha256: importKey })
    await db.jvPriceEvent.createMany({ data: changes })
    return publicVersion(await db.jvPriceVersion.update({ where: { id }, data: {
      revision: { increment: 1 }, entries: validateEntries(next) as unknown as Prisma.InputJsonValue,
      contentSha256: priceDigest(profile, version.baseProvider, next),
    } }))
  })
}

export function previewImpact(profile: PriceProfile, before?: ManagedPrice, after?: ManagedPrice) {
  const config = getJvUiFormConfig(profile)
  const input = {
    orderId: 'JV-LINE-PRICE-CONTROL', profile, uiSchemaVersion: config.schemaVersion, rulesVersion: config.rulesVersion,
    positions: [{ id: 'line', slot: 1, family: 'LINE', quantity: '1', calculation: config.families.LINE }],
  }
  function run(price?: ManagedPrice) {
    const result = calculateJvPreview(input, price)
    const line = result.calculation.positions[0]?.calculation
    const material = line && 'materialSubtotal' in line ? line.materialSubtotal : undefined
    const cost = material && 'supportedSubtotal' in material ? material.supportedSubtotal : undefined
    const commercial = line && 'commercial' in line ? line.commercial : undefined
    const subtotal = commercial && 'q56' in commercial ? commercial.q56 : undefined
    return { status: result.status, rules: result.versions.rules, sale: result.calculation.totalSalePrice,
      materialCost: cost, costSubtotal: subtotal, version: price ? versionToken(price.id) : getJvPriceProviderVersion(profile) }
  }
  const previous = run(before), proposed = run(after)
  const difference = (left: typeof previous.sale, right: typeof proposed.sale) =>
    left && right ? priceDifference(left, right) : null
  return {
    scenario: 'Подтверждённая конфигурация Line из серверной формы',
    status: previous.status === 'COMPLETE' && proposed.status === 'COMPLETE' ? 'VERIFIED_ENGINE' : 'UNVERIFIED',
    previous, proposed, saleChange: difference(previous.sale, proposed.sale),
    costChange: difference(previous.costSubtotal, proposed.costSubtotal),
    materialChange: difference(previous.materialCost, proposed.materialCost),
  }
}

export async function getImpact(profile: PriceProfile, id: string | null) {
  const [before, after] = await Promise.all([activeVersion(profile), id ? versionById(profile, id) : null])
  return previewImpact(profile, before ? checkedPrice(before, profile) : undefined, after ? checkedPrice(after, profile) : undefined)
}

export function transitionPrice(profile: PriceProfile, id: string, revision: number,
  action: 'SUBMIT' | 'APPROVE' | 'RETURN', reason: string, actorId: string) {
  return locked(profile, async db => {
    const version = await versionById(profile, id, db)
    assertRevision(version, revision)
    assertState(version, action === 'SUBMIT' ? 'DRAFT' : 'PENDING_APPROVAL')
    const price = checkedPrice(version, profile)
    if (action !== 'RETURN' && previewImpact(profile, undefined, price).status !== 'VERIFIED_ENGINE') {
      throw new PriceError(422, 'PRICE_NOT_VERIFIED', 'Контрольный расчёт Line не подтверждён.')
    }
    const next = await db.jvPriceVersion.update({ where: { id }, data: {
      state: action === 'SUBMIT' ? 'PENDING_APPROVAL' : action === 'APPROVE' ? 'APPROVED' : 'DRAFT',
      revision: { increment: 1 }, ...(action === 'APPROVE' ? { approvedAt: new Date(), approverId: actorId } : {}),
    } })
    await db.jvPriceEvent.create({ data: { versionId: id, profile, actorId, action, reason } })
    return publicVersion(next)
  })
}

export function activatePrice(profile: PriceProfile, id: string | null, expected: string | null, reason: string, actorId: string) {
  return locked(profile, async db => {
    const before = await activeVersion(profile, db)
    const current = before?.id ?? null
    if (id === current) return { activeVersionId: current, unchanged: true }
    if (expected !== current) throw new PriceError(409, 'PRICE_ACTIVATION_CONFLICT', 'Активная версия уже изменилась.')
    const version = id ? await versionById(profile, id, db) : null
    if (version) {
      assertState(version, 'APPROVED')
      checkedPrice(version, profile)
    }
    await db.jvPriceCatalog.update({ where: { profile }, data: { activeVersionId: id } })
    await db.jvPriceEvent.create({ data: { profile, versionId: id, action: 'ACTIVATE',
      previousValue: current, value: id, actorId, reason } })
    return { activeVersionId: id, unchanged: false }
  })
}

export async function rowsWithComparison(profile: PriceProfile, id: string | null) {
  const [before, after] = await Promise.all([activeVersion(profile), id ? versionById(profile, id) : null])
  const baseline = getBaselineLinePrices(profile)
  const active = catalogRows(baseline, before ? checkedPrice(before, profile).entries : {})
  const selected = catalogRows(baseline, after ? checkedPrice(after, profile).entries : {})
  return selected.map((row, i) => {
    const previousCost = active[i].cost
    return { ...row, previousCost, changed: row.cost !== previousCost, difference: priceDifference(previousCost, row.cost) }
  })
}

export type { PriceEntry }
