import Fastify, { LogController } from 'fastify'
import { registerPlugins } from './plugins'
import { registerRoutes } from './routes'
import fastifyStatic from '@fastify/static'
import * as path from 'path'
import { randomUUID } from 'node:crypto'
import { prisma } from './lib/prisma'
import { registerOperations } from './lib/operations'

const app = Fastify({ logger: true, logController: new LogController({ disableRequestLogging: true }), requestIdHeader: false, genReqId: () => randomUUID(),
  requestTimeout: 120_000, connectionTimeout: 120_000 })

async function start() {
  await registerPlugins(app)
  registerOperations(app, () => prisma.$queryRaw`SELECT 1`)
  app.addHook('onClose', () => prisma.$disconnect())

  // Раздаём собранный фронтенд
  app.register(fastifyStatic, {
    root: path.resolve(process.cwd(), '../frontend/dist'),
    prefix: '/',
  })

  await registerRoutes(app, { useManagedPrices: true })

  // SPA fallback — все не-API запросы отдают index.html
  app.setNotFoundHandler((req, reply) => {
    if (!req.url.startsWith('/api') && !req.url.startsWith('/uploads')) {
      reply.sendFile('index.html', path.resolve(process.cwd(), '../frontend/dist'))
    } else {
      reply.status(404).send({ error: 'Not found' })
    }
  })

  const port = Number(process.env.PORT) || 3001
  await app.listen({ port, host: process.env.BMS_HOST || '0.0.0.0' })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { void app.close().catch(() => { process.exitCode = 1 }) })
  }
  console.log(`Backend running on http://localhost:${port}`)
}

start().catch((err) => {
  console.error(err)
  process.exit(1)
})
