import { spawnSync } from 'node:child_process'

function run(file, args, stage) {
  const result = spawnSync(process.execPath, [file, ...args], {encoding:'utf8', timeout:120_000, maxBuffer:4 * 1024 * 1024})
  if (result.status !== 0) {
    const code = /\bP[1-3]\d{3}\b/.exec(result.stderr ?? '')?.[0] ?? (result.error?.code === 'ETIMEDOUT' ? 'TIMEOUT' : 'FAILED')
    console.error(`${stage}: ${code}. See PRISMA_DIAGNOSTICS.md. The database and files were preserved.`)
    process.exit(1)
  }
  console.log(`${stage}: OK`)
}

const prisma = '/opt/maintenance/node_modules/prisma/build/index.js'
const schema = '/opt/backend/prisma/schema.prisma'
run(prisma, ['migrate','deploy','--schema',schema], 'MIGRATION')
run('dist/apps/backend/src/prisma/seed.js', [], 'INITIAL_ACCOUNT')
