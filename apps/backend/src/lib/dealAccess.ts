import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Prisma } from '@prisma/client'
import type { Identity } from './session'
import { requireBmsStaff } from './auth'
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

async function checkDealAccess(request: FastifyRequest, reply: FastifyReply, mode: 'deal' | 'open-deal' | 'lead') {
  await requireBmsStaff(request, reply)
  if (reply.sent || !request.user) return
  const { id, itemId, dsId, serviceId } = (request.params ?? {}) as {
    id?: string; itemId?: string; dsId?: string; serviceId?: string
  }
  if (!id) return
  const deal = await prisma.deal.findUnique({
    where: { id }, select: { assigneeId: true, creatorId: true, stage: true, isLead: true },
  })
  if (!deal || Boolean(deal.isLead) !== (mode === 'lead') || !canAccessDeal(request.user, deal)) {
    return reply.code(404).send({ error: 'Не найдена' })
  }
  if (mode === 'open-deal' && (deal.stage === 'COMPLETED' || deal.stage === 'FAILED')) {
    return reply.code(409).send({ error: 'Сделка закрыта' })
  }
  const selected = { select: { id: true } } as const
  if ((itemId && !await prisma.dealItem.findUnique({ where: { id: itemId, dealId: id }, ...selected }))
    || (dsId && !await prisma.dealSystem.findUnique({ where: { id: dsId, dealId: id }, ...selected }))
    || (serviceId && !await prisma.dealService.findUnique({ where: { id: serviceId, dealId: id }, ...selected }))) {
    return reply.code(404).send({ error: 'Позиция не найдена' })
  }
}

export const requireDealAccess = (request: FastifyRequest, reply: FastifyReply) => checkDealAccess(request, reply, 'deal')
export const requireOpenDealAccess = (request: FastifyRequest, reply: FastifyReply) => checkDealAccess(request, reply, 'open-deal')
export const requireLeadAccess = (request: FastifyRequest, reply: FastifyReply) => checkDealAccess(request, reply, 'lead')

export function isScalarPatch(value: unknown, fields: readonly string[]) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, field]) =>
      fields.includes(key) && (field === null || ['string', 'number', 'boolean'].includes(typeof field)))
}
