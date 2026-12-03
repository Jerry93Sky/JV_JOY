import { FastifyInstance } from 'fastify'
import fastifyCors from '@fastify/cors'
import { registerSession, type ResolveIdentity } from '../lib/session'
import { registerLimits } from '../lib/rateLimits'
import fastifyCookie from '@fastify/cookie'
import fastifyMultipart from '@fastify/multipart'

export async function registerPlugins(app: FastifyInstance, resolveIdentity?: ResolveIdentity) {
  registerSession(app, resolveIdentity)
  registerLimits(app)
  await app.register(fastifyCors, {
    origin: process.env.FRONTEND_URL || 'http://localhost:5173',
    credentials: true,
  })

  await app.register(fastifyCookie)

  await app.register(fastifyMultipart, {
    limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  })
}
