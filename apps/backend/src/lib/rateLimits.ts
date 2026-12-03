import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'

type Scope = 'login' | 'preview' | 'trace' | 'write' | 'files'
type Entry = { expires: number; count: number }
const minute = 60_000
const defaults: Record<Scope, number> = { login: 40, preview: 180, trace: 300, write: 120, files: 120 }
const keyCapacity = 4096

declare module 'fastify' {
  interface FastifyInstance {
    consumeQuota(scope: Scope, identity: string): number
  }
}

export function quota(scope: Scope, request: FastifyRequest, reply: FastifyReply) {
  const identity = scope === 'login' ? request.ip : request.user?.id
  const seconds = identity ? request.server.consumeQuota(scope, identity) : 0
  if (seconds > 0) return reply.code(429).header('Retry-After', String(seconds))
    .send({ error: { code: 'RATE_LIMITED', message: 'Слишком много запросов. Повторите позже.' } })
}

export function positiveConfig(name: string, fallback: number, max = 9999) {
  const value = process.env[name]
  if (value === undefined) return fallback
  if (!/^[1-9]\d{0,3}$/.test(value) || Number(value) > max) throw new Error('Недопустимый лимит ' + name)
  return Number(value)
}

export function registerLimits(app: FastifyInstance) {
  const limits = { ...defaults }
  for (const scope of Object.keys(defaults) as Scope[]) {
    limits[scope] = positiveConfig('BMS_RATE_' + scope.toUpperCase(), defaults[scope])
  }

  const entries = new Map<string, Entry>()
  app.decorate('consumeQuota', (scope: Scope, identity: string) => {
    const now = Date.now()
    const key = scope + ':' + identity
    let record = entries.get(key)
    if (!record || record.expires <= now) {
      entries.delete(key)
      // Insertion order matches expiration order, including under sustained traffic.
      while (entries.size > 0) {
        const [first, oldest] = entries.entries().next().value!
        if (oldest.expires > now) break
        entries.delete(first)
      }
      if (entries.size >= keyCapacity) return Math.max(1, Math.ceil((entries.values().next().value!.expires - now) / 1000))
      record = { expires: now + minute, count: 0 }
      entries.set(key, record)
    }
    if (record.count >= limits[scope]) return Math.max(1, Math.ceil((record.expires - now) / 1000))
    record.count++
    return 0
  })
}
