import Fastify from 'fastify'
import { registerPlugins } from './plugins'
import { registerRoutes } from './routes'
import fastifyStatic from '@fastify/static'
import * as path from 'path'
import * as fs from 'fs'
import { randomUUID } from 'node:crypto'
import { prisma } from './lib/prisma'
import { hardenUploadResponse, registerOperations } from './lib/operations'

const app = Fastify({ logger: true, disableRequestLogging: true, requestIdHeader: false, genReqId: () => randomUUID() })

const UPLOAD_DIR = path.resolve(process.cwd(), 'uploads')
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true })

async function start() {
  await registerPlugins(app)
  registerOperations(app, () => prisma.$queryRaw`SELECT 1`)
  app.addHook('onClose', () => prisma.$disconnect())

  // Раздаём собранный фронтенд
  app.register(fastifyStatic, {
    root: path.resolve(process.cwd(), '../frontend/dist'),
    prefix: '/',
  })

  // Раздаём загруженные файлы
  app.register(async uploads => {
    uploads.addHook('onSend', async (_request, reply, payload) => {
      hardenUploadResponse(reply)
      return payload
    })
    await uploads.register(fastifyStatic, { root: UPLOAD_DIR, prefix: '/uploads/', decorateReply: false })
  })

  await registerRoutes(app)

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
