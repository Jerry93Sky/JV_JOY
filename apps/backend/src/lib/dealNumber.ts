import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'

export function createNumberedDeal<T>(create: (transaction: Prisma.TransactionClient, number: string) => Promise<T>): Promise<T> {
  return prisma.$transaction(async transaction => {
    // Both lead and deal creation share the same numbering space.
    await transaction.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(1869217652)`
    const year = String(new Date().getFullYear())
    const [stats] = await transaction.$queryRaw<{ count: bigint; last: bigint }[]>`
      SELECT count(*) AS count,
        coalesce(max(CASE WHEN "number" ~ '^[0-9]{4}-[0-9]{1,14}$' AND split_part("number", '-', 1) = ${year}
          THEN split_part("number", '-', 2)::bigint END), 0) AS last
      FROM "Deal"`
    const next = (stats.count > stats.last ? stats.count : stats.last) + 1n
    return create(transaction, `${year}-${String(next).padStart(4, '0')}`)
  })
}
