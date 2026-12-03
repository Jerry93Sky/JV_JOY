import { FastifyRequest, FastifyReply } from 'fastify'
import type { Role as PrismaRole } from '@prisma/client'
import type { Role as SharedRole } from '@bms/shared'
import { BMS_MANAGER_ROLES, BMS_STAFF_ROLES } from '@bms/shared'
import { quota } from './rateLimits'

type AuthRole = PrismaRole | SharedRole

export async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  const identity = req.server.jwt.verifyBearer(req.headers.authorization)
  req.user = identity ? await req.server.resolveIdentity(identity) : null
  if (!req.user) {
    return reply.status(401).send({ error: 'Не авторизован' })
  }
  const route = req.routeOptions.url
  if (route?.includes('/calculate-preview')) return quota('preview', req, reply)
  if (route?.endsWith('/trace')) return quota('trace', req, reply)
  if (route?.startsWith('/api/uploads/') || route?.startsWith('/uploads/') || route?.endsWith('/upload')) {
    return quota('files', req, reply)
  }
  if (route?.startsWith('/api/jv/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return quota('write', req, reply)
}

export function requireRole(...roles: AuthRole[]) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    await requireAuth(req, reply)
    if (!reply.sent && req.user && !roles.includes(req.user.role)) return reply.status(403).send({ error: 'Недостаточно прав' })
  }
}

export const requireBmsManager = requireRole(...BMS_MANAGER_ROLES)
export const requireBmsStaff = requireRole(...BMS_STAFF_ROLES)
