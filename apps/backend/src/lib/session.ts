import { sign, verify, type SignOptions } from 'jsonwebtoken'
import type { FastifyInstance } from 'fastify'
import { Role } from '@prisma/client'
import { prisma } from './prisma'

export type Identity = { id: string; role: Role }
export type ResolveIdentity = (identity: Identity) => Promise<Identity | null>

declare module 'fastify' {
  interface FastifyInstance {
    jwt: {
      sign(payload: object, options?: Pick<SignOptions, 'expiresIn'>): string
      verifyBearer(header: string | undefined): Identity | null
    }
    resolveIdentity: ResolveIdentity
  }
  interface FastifyRequest {
    user: Identity | null
  }
}

async function findActiveUser(identity: Identity): Promise<Identity | null> {
  const row = await prisma.user.findUnique({
    where: { id: identity.id },
    select: { id: true, role: true, isActive: true },
  })
  return row?.isActive ? { id: row.id, role: row.role } : null
}

export function registerSession(app: FastifyInstance, resolveIdentity: ResolveIdentity = findActiveUser) {
  const secret = process.env.JWT_SECRET
  if (!secret?.trim() || ['change-me-in-production', 'replace-with-a-random-secret'].includes(secret.trim())) {
    throw new Error('Для запуска необходимо задать уникальный JWT_SECRET.')
  }

  app.decorateRequest('user', null)
  app.decorate('resolveIdentity', resolveIdentity)
  app.decorate('jwt', {
    sign(payload: object, options?: Pick<SignOptions, 'expiresIn'>) {
      return sign(payload, secret, {
        algorithm: 'HS256',
        ...(!('exp' in payload) ? { expiresIn: options?.expiresIn ?? '8h' } : {}),
      })
    },
    verifyBearer(header: string | undefined): Identity | null {
      if (!header || header.length > 4096) return null
      const match = /^Bearer ([^\s,]+)$/i.exec(header)
      if (!match) return null
      try {
        const claims = verify(match[1], secret, { algorithms: ['HS256'] })
        if (typeof claims === 'string' || typeof claims.id !== 'string' || !claims.id || claims.id.length > 100
          || !Object.values(Role).includes(claims.role) || !Number.isSafeInteger(claims.exp)) return null
        return { id: claims.id, role: claims.role }
      } catch {
        return null
      }
    },
  })
}
