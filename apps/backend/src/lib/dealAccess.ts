import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Prisma } from '@prisma/client'
import type { Identity } from './session'
import { requireAuth } from './auth'
import { prisma } from './prisma'

export function managesDealScope(identity: Identity) {
  return identity.role === 'OWNER' || identity.role === 'ADMIN'
}

export function dealScope(identity: Identity): Prisma.DealWhereInput {
  if (managesDealScope(identity)) return {}
  if (identity.role === 'USER' || identity.role === 'ENGINEER') {
    return { OR: [{ assigneeId: identity.id }, { creatorId: identity.id }] }
  }
  return { id: { in: [] } }
}

export function canAccessDeal(identity: Identity, deal: { assigneeId: string; creatorId: string }) {
  return managesDealScope(identity) || ((identity.role === 'USER' || identity.role === 'ENGINEER')
    && (deal.assigneeId === identity.id || deal.creatorId === identity.id))
}

export async function requireDealAccess(request: FastifyRequest, reply: FastifyReply) {
  await requireAuth(request, reply)
  if (reply.sent || !request.user) return
  const { id, itemId, dsId, serviceId } = (request.params ?? {}) as {
    id?: string; itemId?: string; dsId?: string; serviceId?: string
  }
  if (!id) {
    if (request.user.role === 'GUEST' && request.method !== 'GET' && request.method !== 'HEAD') {
      return reply.code(403).send({ error: 'Недостаточно прав' })
    }
    return
  }
  if (!managesDealScope(request.user)) {
    const deal = await prisma.deal.findUnique({ where: { id }, select: { assigneeId: true, creatorId: true } })
    if (!deal || !canAccessDeal(request.user, deal)) return reply.code(404).send({ error: 'Не найдена' })
  }
  const selected = { select: { id: true } } as const
  if ((itemId && !await prisma.dealItem.findUnique({ where: { id: itemId, dealId: id }, ...selected }))
    || (dsId && !await prisma.dealSystem.findUnique({ where: { id: dsId, dealId: id }, ...selected }))
    || (serviceId && !await prisma.dealService.findUnique({ where: { id: serviceId, dealId: id }, ...selected }))) {
    return reply.code(404).send({ error: 'Позиция не найдена' })
  }
}

export function isScalarPatch(value: unknown, fields: readonly string[]) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, field]) =>
      fields.includes(key) && (field === null || ['string', 'number', 'boolean'].includes(typeof field)))
}
