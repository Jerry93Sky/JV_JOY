import { FastifyInstance } from 'fastify'
import { prisma } from '../lib/prisma'
import { requireBmsManager, requireBmsStaff, requireRole } from '../lib/auth'
import { Role } from '@bms/shared'
import { z } from 'zod'

const productFields = z.strictObject({
  sku: z.string().min(1), name: z.string().min(1), typeId: z.string().min(1), unit: z.string().min(1),
  isPaintable: z.boolean().optional(), affectedByDiscount: z.boolean().optional(),
  markupRetail: z.number().optional(), markupWholesale: z.number().optional(),
  priceRetail: z.number().optional(), priceWholesale: z.number().optional(),
  minStockLevel: z.number().nullable().optional(), bundleLength: z.number().nullable().optional(),
  paintingPricePerUnit: z.number().nullable().optional(), paintingPricePerMeter: z.number().nullable().optional(),
})
const productPatch = productFields.extend({ isActive: z.boolean() }).partial()

export async function productRoutes(app: FastifyInstance) {
  // Типы комплектующих
  app.get('/types', { preHandler: requireBmsStaff }, async () =>
    prisma.productType.findMany({ orderBy: { order: 'asc' } })
  )
  app.post<{ Body: { name: string } }>('/types', { preHandler: requireRole(Role.OWNER, Role.ADMIN) }, async (req, reply) => {
    const { name } = req.body
    if (!name) return reply.status(400).send({ error: 'Укажите название' })
    // Новый тип добавляется в конец
    const maxOrder = await prisma.productType.aggregate({ _max: { order: true } })
    const nextOrder = (maxOrder._max.order ?? -1) + 1
    return reply.status(201).send(await prisma.productType.create({ data: { name, order: nextOrder } }))
  })
  app.delete<{ Params: { id: string } }>('/types/:id', { preHandler: requireRole(Role.OWNER, Role.ADMIN) }, async (req, reply) => {
    await prisma.productType.delete({ where: { id: req.params.id } })
    return { ok: true }
  })
  // Переупорядочить типы
  app.post<{ Body: { ids: string[] } }>(
    '/types/reorder', { preHandler: requireRole(Role.OWNER, Role.ADMIN) }, async (req) => {
      await prisma.$transaction(
        req.body.ids.map((id, idx) => prisma.productType.update({ where: { id }, data: { order: idx } }))
      )
      return { ok: true }
    }
  )

  // Товары
  app.get<{ Querystring: { q?: string; typeId?: string } }>('/', { preHandler: requireBmsStaff }, async (req) => {
    const { q, typeId } = req.query
    return prisma.product.findMany({
      where: {
        isActive: true,
        ...(typeId ? { typeId } : {}),
        ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { sku: { contains: q, mode: 'insensitive' } }] } : {}),
      },
      include: { type: true },
      orderBy: { name: 'asc' },
    })
  })

  app.get<{ Params: { id: string } }>('/:id', { preHandler: requireBmsStaff }, async (req, reply) => {
    const p = await prisma.product.findUnique({ where: { id: req.params.id }, include: { type: true } })
    if (!p) return reply.status(404).send({ error: 'Не найден' })
    return p
  })

  app.post('/', { preHandler: requireBmsManager }, async (req, reply) => {
      const input = productFields.safeParse(req.body)
      if (!input.success) return reply.status(400).send({ error: 'Проверьте поля карточки товара' })
      const exists = await prisma.product.findUnique({ where: { sku: input.data.sku } })
      if (exists) return reply.status(409).send({ error: 'Артикул уже существует' })
      return reply.status(201).send(await prisma.product.create({
        data: input.data,
        include: { type: true },
      }))
    }
  )

  app.patch<{ Params: { id: string } }>(
    '/:id', { preHandler: requireBmsManager }, async (req, reply) => {
      const input = productPatch.safeParse(req.body)
      if (!input.success) return reply.status(400).send({ error: 'Проверьте поля карточки товара' })
      const p = await prisma.product.findUnique({ where: { id: req.params.id } })
      if (!p) return reply.status(404).send({ error: 'Не найден' })
      const data = input.data
      for (const field of ['bundleLength', 'minStockLevel', 'paintingPricePerUnit', 'paintingPricePerMeter'] as const) {
        if (data[field] === 0) data[field] = null
      }
      return prisma.product.update({ where: { id: req.params.id }, data, include: { type: true } })
    }
  )
}
