import type { FastifyInstance, FastifyReply } from 'fastify'
import { CompanyFileType, DealFileType } from '@prisma/client'
import { createWriteStream } from 'node:fs'
import { mkdir, open, realpath, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { requireAuth } from '../lib/auth'
import { prisma } from '../lib/prisma'
import type { Identity } from '../lib/session'
import { canAccessDeal, managesDealScope } from '../lib/dealAccess'
import { positiveConfig } from '../lib/rateLimits'

const uploadRoot = () => path.resolve(process.env.BMS_UPLOAD_DIR || 'uploads')
const objectId = /^[a-zA-Z0-9_-]{1,100}$/
const fileName = /^[a-zA-Z0-9_-]{1,100}(?:\.[a-zA-Z0-9]{1,16})?$/
const dealSelect = { id: true, assigneeId: true, creatorId: true, stage: true } as const
let openDownloads = 0

function contained(root: string, candidate: string) {
  const relative = path.relative(root, candidate)
  return relative !== '' && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}
function unavailable(reply: FastifyReply) {
  return reply.code(404).send({ error: 'Файл не найден или недоступен' })
}

export function parseUploadKey(key: string) {
  const segments = key.split('/')
  const [kind, id, name] = segments
  if (kind === 'receipts' && segments.length === 2 && fileName.test(id)) return { kind, id: null, name: id } as const
  if ((kind === 'deals' || kind === 'companies') && segments.length === 3 && objectId.test(id) && fileName.test(name)) {
    return { kind, id, name } as const
  }
  return null
}

async function resolveAttachment(identity: Identity, key: NonNullable<ReturnType<typeof parseUploadKey>>, url: string) {
  if (key.kind === 'deals') {
    const deal = await prisma.deal.findUnique({ where: { id: key.id }, select: {
      ...dealSelect, invoiceUrl: true, glassDrawingUrl: true,
      files: { where: { url }, select: { name: true }, take: 1 },
      proposals: { where: { url }, select: { id: true }, take: 1 },
    } })
    if (!deal || !canAccessDeal(identity, deal)) return null
    if (deal.files.length) return deal.files[0].name
    return deal.invoiceUrl === url || deal.glassDrawingUrl === url || deal.proposals.length ? key.name : null
  }
  if (!managesDealScope(identity)) return null
  if (key.kind === 'companies') {
    const file = await prisma.companyFile.findFirst({ where: { companyId: key.id, url }, select: { name: true } })
    return file?.name ?? null
  }
  const receipt = await prisma.receipt.findFirst({ where: { photoUrl: url }, select: { id: true } })
  return receipt ? key.name : null
}

function previewMime(name: string, bytes: Buffer) {
  const extension = path.extname(name).toLowerCase()
  if (extension === '.pdf' && bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf'
  if (extension === '.png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (['.jpg', '.jpeg'].includes(extension) && bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg'
  if (extension === '.webp' && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (extension === '.gif' && /^(GIF87a|GIF89a)$/.test(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif'
  return null
}

export async function fileDownloadRoutes(app: FastifyInstance) {
  const downloadLimit = positiveConfig('BMS_DOWNLOAD_IN_FLIGHT', 16, 128)
  app.get<{ Params: { '*': string }; Querystring: { download?: string } }>('/*', { onRequest: requireAuth }, async (request, reply) => {
    const raw = request.params['*']
    const key = parseUploadKey(raw)
    if (!key || !request.user) return unavailable(reply)
    const display = await resolveAttachment(request.user, key, '/uploads/' + raw)
    if (!display) return unavailable(reply)
    if (openDownloads >= downloadLimit) return reply.code(503).header('Retry-After', '2').send({ error: 'Слишком много скачиваний' })
    openDownloads++

    let file: Awaited<ReturnType<typeof open>> | undefined
    let streaming = false
    try {
      const root = await realpath(uploadRoot())
      const location = await realpath(path.join(root, raw))
      if (!contained(root, location)) return unavailable(reply)
      file = await open(location, 'r')
      const details = await file.stat()
      if (!details.isFile()) return unavailable(reply)
      const signature = Buffer.alloc(12)
      const { bytesRead } = await file.read(signature, 0, signature.length, 0)
      const preview = previewMime(key.name, signature.subarray(0, bytesRead))
      const mode = request.query.download === '1' || !preview ? 'attachment' : 'inline'
      const encoded = encodeURIComponent(Buffer.from(display.slice(0, 200)).toString('utf8'))
        .replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16))
      reply.type(preview ?? 'application/octet-stream')
        .header('Content-Disposition', mode + '; filename="download"; filename*=UTF-8\'\'' + encoded)
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cross-Origin-Resource-Policy', 'same-origin')
        .header('Content-Length', details.size)
      if (request.method === 'HEAD') return reply.send()
      const stream = file.createReadStream({ start: 0 })
      file = undefined // stream owns the handle
      streaming = true
      stream.once('close', () => { openDownloads-- })
      reply.raw.once('close', () => stream.destroy())
      return reply.send(stream)
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        return unavailable(reply)
      }
      throw error
    } finally {
      if (!streaming) openDownloads--
      await file?.close()
    }
  })
}

type WriteKind = 'deals' | 'companies' | 'receipts'
export async function fileRoutes(app: FastifyInstance) {
  const uploadLimit = positiveConfig('BMS_UPLOAD_IN_FLIGHT', 4, 32)
  let uploading = 0
  for (const kind of ['deals', 'companies', 'receipts'] as const satisfies readonly WriteKind[]) {
    app.post<{ Params: { id: string }; Querystring: { type?: string } }>(
      '/' + kind + '/:id/upload', { onRequest: requireAuth }, async (request, reply) => {
        const { id } = request.params
        const identity = request.user!
        if (!objectId.test(id)) return unavailable(reply)
        if (kind === 'deals') {
          const deal = await prisma.deal.findUnique({ where: { id }, select: dealSelect })
          if (!deal || !canAccessDeal(identity, deal)) return unavailable(reply)
          if (deal.stage === 'COMPLETED' || deal.stage === 'FAILED') return reply.code(409).send({ error: 'Сделка закрыта' })
        } else {
          if (!managesDealScope(identity)) return unavailable(reply)
          const object = kind === 'companies'
            ? await prisma.company.findUnique({ where: { id }, select: { id: true } })
            : await prisma.receipt.findUnique({ where: { id }, select: { id: true } })
          if (!object) return unavailable(reply)
        }
        const requestedType = request.query.type
        const dealType = Object.values(DealFileType).find(type => type === requestedType) ?? DealFileType.ATTACHMENT
        const companyType = Object.values(CompanyFileType).find(type => type === requestedType) ?? CompanyFileType.PARTNER_CARD
        if (kind === 'companies' && requestedType !== undefined && requestedType !== companyType) {
          return reply.code(400).send({ error: 'Неподдерживаемый тип файла компании' })
        }
        if (uploading >= uploadLimit) return reply.code(503).header('Retry-After', '2').send({ error: 'Слишком много загрузок' })
        uploading++
        let partial: string | undefined
        let stored: string | undefined
        try {
          const data = await request.file({ limits: { files: 1, parts: 1 } })
          if (!data) return reply.code(400).send({ error: 'Файл не найден' })
          const root = uploadRoot()
          const parts = kind === 'receipts' ? [kind] : [kind, id]
          const parent = path.join(root, ...parts)
          await mkdir(parent, { recursive: true })
          const [realRoot, realParent] = await Promise.all([realpath(root), realpath(parent)])
          if (!contained(realRoot, realParent)) throw new Error('Недопустимый каталог вложений')
          const extension = path.extname(data.filename)
          const name = randomUUID() + (/^\.[a-zA-Z0-9]{1,16}$/.test(extension) ? extension.toLowerCase() : '')
          partial = path.join(realParent, name + '.partial')
          await pipeline(data.file, createWriteStream(partial, { flags: 'wx' }))
          if (data.file.truncated) return reply.code(413).send({ error: 'Файл слишком большой' })
          const finalPath = path.join(realParent, name)
          await rename(partial, finalPath)
          stored = finalPath
          partial = undefined
          const url = '/uploads/' + [...parts, name].join('/')
          const displayName = data.filename.slice(0, 240)
          const result = await prisma.$transaction(async tx => {
            if (kind === 'receipts') {
              await tx.receipt.update({ where: { id }, data: { photoUrl: url } })
              return { ok: true, url }
            }
            if (kind === 'companies') return { ok: true, file: await tx.companyFile.create({
              data: { companyId: id, url, name: displayName, type: companyType },
            }) }
            if (dealType === 'INVOICE' || dealType === 'GLASS_DRAWING') {
              await tx.deal.update({ where: { id }, data: dealType === 'INVOICE' ? { invoiceUrl: url } : { glassDrawingUrl: url } })
            }
            return { ok: true, file: await tx.dealFile.create({ data: { dealId: id, url, name: displayName, type: dealType } }) }
          })
          stored = undefined
          return result
        } finally {
          uploading--
          if (partial) await unlink(partial).catch(() => undefined)
          if (stored) await unlink(stored).catch(() => undefined)
        }
      },
    )
  }
}
