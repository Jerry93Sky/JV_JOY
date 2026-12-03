import { inspectFormula } from '../lib/formulaEngine'
import { prisma } from '../lib/prisma'

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? '')
  if (process.argv[2] !== '--isolated-r72-restore' || url.protocol !== 'postgresql:'
    || url.hostname !== '127.0.0.1' || url.port !== '55473' || url.pathname !== '/jv_r72'
    || url.username !== 'r72test' || url.search || url.hash) {
    throw new Error('Проверка разрешена только на восстановленной копии R7.2 (127.0.0.1:55473/jv_r72).')
  }
  const groups = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`
    return {
      Service: await tx.service.findMany({ select: { id: true, priceFormula: true } }),
      GlazingSystem: await tx.glazingSystem.findMany({ select: { id: true, installFormula: true, installCostFormula: true, glassFormula: true } }),
      SystemGlass: await tx.systemGlass.findMany({ select: { id: true, widthFormula: true, heightFormula: true, quantityFormula: true } }),
      SystemParameter: await tx.systemParameter.findMany({ select: { id: true, formula: true } }),
      SystemComponent: await tx.systemComponent.findMany({ select: { id: true, formula: true } }),
    }
  })
  const findings = []
  let total = 0
  for (const [table, records] of Object.entries(groups)) {
    for (const { id, ...columns } of records) {
      for (const [column, text] of Object.entries(columns)) {
        if (text == null) continue
        total++
        const inspection = inspectFormula(text)
        if (!inspection.compatible) findings.push({ table, id, column, reason: inspection.reason })
      }
    }
  }
  console.log(JSON.stringify({ total, compatible: total - findings.length, findings,
    status: !total ? 'NOT_RUN' : findings.length ? 'REVIEW_REQUIRED' : 'AST_COMPATIBLE' }, null, 2))
}

main()
  .catch(() => { console.error('Проверка изолированной копии не выполнена.'); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
