import { inspectFormula } from '../lib/formulaEngine'
import { prisma } from '../lib/prisma'

async function main() {
  const [mode] = process.argv.slice(2)
  const url = new URL(process.env.DATABASE_URL ?? '')
  const rehearsal = mode === '--r73-rehearsal' && url.port === '55476'
    && url.pathname === '/jv_r73_lab' && url.username === 'r73lab'
  const copy = mode === '--isolated-copy' && /^\/\w+_preflight$/.test(url.pathname)
    && url.port !== '' && !['5432', '55433'].includes(url.port) && url.username === 'bms_formula_audit'
  if ((!rehearsal && !copy) || url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.search || url.hash) {
    throw new Error('ISOLATED_DATABASE_REQUIRED')
  }
  const groups = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`
    const [identity] = await tx.$queryRaw<Array<{ database: string; login: string; readOnly: string; canWrite: boolean }>>`
      SELECT current_database() AS database, current_user AS login,
        current_setting('transaction_read_only') AS "readOnly",
        EXISTS (
          SELECT FROM information_schema.tables t
          WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'
            AND has_table_privilege(format('%I.%I', t.table_schema, t.table_name), 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
        ) AS "canWrite"`
    if (identity?.database !== url.pathname.slice(1) || identity.login !== url.username || identity.readOnly !== 'on'
      || (copy && identity.canWrite)) {
      throw new Error('UNEXPECTED_DATABASE_ACCESS')
    }
    return {
      GlazingSystem: await tx.glazingSystem.findMany({ select: { id: true, installFormula: true, installCostFormula: true, glassFormula: true } }),
      SystemParameter: await tx.systemParameter.findMany({ select: { id: true, formula: true } }),
      SystemComponent: await tx.systemComponent.findMany({ select: { id: true, formula: true } }),
      SystemGlass: await tx.systemGlass.findMany({ select: { id: true, widthFormula: true, heightFormula: true, quantityFormula: true } }),
      Service: await tx.service.findMany({ select: { id: true, priceFormula: true } }),
    }
  }, { timeout: 60_000 })
  const rows = Object.entries(groups).flatMap(([table, records]) =>
    records.flatMap(({ id, ...fields }) => Object.entries(fields).flatMap(([field, source]) => {
      if (source == null || source === '') return []
      const inspection = inspectFormula(source)
      const status = inspection.compatible ? 'COMPATIBLE' :
        inspection.reason === 'SYNTAX' ? 'INCOMPATIBLE' :
          ['PARSER_FAILURE', 'PARSER_LIMIT'].includes(inspection.reason) ? 'NOT_VERIFIED' : 'REQUIRES_REVIEW'
      return [{ table, recordId: id, field, status, ...(!inspection.compatible && { reason: inspection.reason }) }]
    })))
  const counts = Object.fromEntries(['COMPATIBLE', 'INCOMPATIBLE', 'REQUIRES_REVIEW', 'NOT_VERIFIED']
    .map(status => [status, rows.filter(row => row.status === status).length]))
  console.log(JSON.stringify({ dataset: rehearsal ? 'SYNTHETIC_R73_RESTORE' : 'AUTHORIZED_ISOLATED_COPY',
    transaction: 'READ_ONLY', total: rows.length, counts, rows }, null, 2))
}

main()
  .catch(error => {
    const code = error instanceof Error && ['ISOLATED_DATABASE_REQUIRED', 'UNEXPECTED_DATABASE_ACCESS'].includes(error.message)
      ? error.message : 'FORMULA_PREFLIGHT_FAILED'
    console.error(code)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
