import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, readdir, rename, stat, statfs, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const root = fileURLToPath(new URL('../..', import.meta.url))
const args = process.argv.slice(2)
const lab = args[0] === '--lab=r72' ? (args.shift(), 'r72') : 'r71'
const database = `jv_${lab}`
const user = `${lab}test`
const context = 'desktop-linux'
const migrationFolder = path.join(root, 'apps', 'backend', 'prisma', 'migrations')
const appVersion = () => execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()

function docker(args, options = {}) {
  const result = spawnSync('docker', ['--context', context, ...args], {
    timeout: 600_000, encoding: 'utf8', ...options,
  })
  if (result.status !== 0) throw new Error(`Команда PostgreSQL или Docker завершилась ошибкой на стенде ${lab}.`)
  return result.stdout?.trim()
}

function sql(container, command) {
  return docker(['exec', '-i', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', database],
    { input: command, maxBuffer: 2 * 1024 * 1024 })
}

function checkedContainer(role) {
  const endpoint = docker(['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}'])
  if (!endpoint?.startsWith('npipe://')) throw new Error('Требуется локальный Docker Desktop для Windows.')
  const name = `jv-${lab}-${role}`
  const info = docker(['inspect', '--format', '{{index .Config.Labels "com.jvjoy.environment"}}|{{index .Config.Labels "com.jvjoy.database-role"}}|{{.State.Health.Status}}|{{range .Mounts}}{{.Name}} {{end}}', name])
  if (info !== `${lab}|${role}|healthy|jv-${lab}-${role}-data`) {
    throw new Error('Контейнер не прошёл проверку имени, меток, тома и состояния readiness.')
  }
  if (sql(name, 'SELECT current_database() || chr(124) || current_user;') !== `${database}|${user}`) {
    throw new Error('Неожиданный экземпляр PostgreSQL.')
  }
  return name
}

async function hashFile(file) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file)) digest.update(chunk)
  return digest.digest('hex')
}

async function version() {
  const names = (await readdir(migrationFolder, { withFileTypes: true }))
    .filter(x => x.isDirectory()).map(x => x.name).sort()
  const migrations = []
  for (const name of names) {
    migrations.push({ name, sha256: await hashFile(path.join(migrationFolder, name, 'migration.sql')) })
  }
  const schema = await hashFile(path.join(migrationFolder, '..', 'schema.prisma'))
  return { schema, migrations }
}

function fingerprint(container) {
  // All output contains counts and digests, including references and versioned money.
  const text = sql(container, String.raw`
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT format(
  'SELECT json_build_array(%L, count(*), encode(sha256(convert_to(coalesce(string_agg(h, '''' ORDER BY h), ''''), ''UTF8'')), ''hex'')) FROM (SELECT encode(sha256(convert_to(to_jsonb(t)::text, ''UTF8'')), ''hex'') AS h FROM public.%I t) r',
  tablename, tablename
) FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
\gexec
SELECT json_build_array('sequence', sequencename, last_value) FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename;
COMMIT;
`)
  return text.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
}

function postgresVersion(container) {
  const number = Number(sql(container, 'SHOW server_version_num;'))
  if (!Number.isSafeInteger(number) || number < 160000 || number >= 170000) throw new Error('Для этой проверки нужна PostgreSQL 16.')
  return number
}

async function backup(destination) {
  const source = checkedContainer('source')
  const postgres = postgresVersion(source)
  const schema = await version()
  const applied = sql(source, 'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name;')
  if (applied.split(/\r?\n/).join('\n') !== schema.migrations.map(value => value.name).join('\n')) {
    throw new Error('Реестр миграций PostgreSQL отличается от исходников.')
  }
  await mkdir(destination, { recursive: true })
  const fsInfo = await statfs(destination, { bigint: true })
  const size = BigInt(sql(source, 'SELECT pg_database_size(current_database());'))
  if (fsInfo.bavail * fsInfo.bsize < size * 2n) throw new Error('Недостаточно места для резервной копии PostgreSQL.')
  const before = fingerprint(source)
  const staging = await mkdtemp(path.join(destination, `.${lab}-partial-`))
  const dump = path.join(staging, 'database.dump')
  const output = await open(dump, 'wx', 0o600)
  const start = performance.now()
  try {
    docker(['exec', source, 'pg_dump', '-Fc', '--no-owner', '--no-acl', '-U', user, '-d', database],
      { stdio: ['ignore', output.fd, 'ignore'] })
    await output.sync()
  } finally { await output.close() }
  const bytes = (await stat(dump)).size
  if (bytes <= 0) throw new Error('Резервная копия пуста.')
  const after = fingerprint(source)
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('Данные менялись во время копирования. Приостановите запись на тестовом стенде и повторите.')
  const metadata = {
    format: 1, scope: 'postgresql-only', createdAt: new Date().toISOString(), appCommit: appVersion(),
    postgres, schema, bytes, sha256: await hashFile(dump), fingerprint: before,
  }
  await writeFile(path.join(staging, 'manifest.json'), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  const published = path.join(destination, `${lab}-postgres-` + randomUUID())
  await rename(staging, published)
  console.log(JSON.stringify({ operation: 'backup', archive: published, bytes, sha256: metadata.sha256, postgres, appCommit: metadata.appCommit, ms: Math.round(performance.now() - start) }))
}

async function restore(directory, confirmation) {
  if (confirmation !== `--confirm-new-${lab}-restore`) throw new Error(`Восстановление требует параметр --confirm-new-${lab}-restore.`)
  const metadata = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'))
  const dump = path.join(directory, 'database.dump')
  if (metadata.format !== 1 || metadata.scope !== 'postgresql-only' || !/^[a-f0-9]{64}$/.test(metadata.sha256)
      || (await stat(dump)).size !== metadata.bytes || metadata.bytes <= 0 || await hashFile(dump) !== metadata.sha256) {
    throw new Error('Размер или SHA-256 копии не совпадает с манифестом.')
  }
  if (JSON.stringify(metadata.schema) !== JSON.stringify(await version())) throw new Error('Схема или миграции отличаются от копии.')
  const target = checkedContainer('restore')
  if (postgresVersion(target) < metadata.postgres) throw new Error('Версия целевой PostgreSQL старше версии источника.')
  // Refuse existing application data and other clients even on the approved test container.
  const empty = sql(target, `SELECT (NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public')
    AND NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()))::int;`)
  if (empty !== '1') throw new Error('Целевая тестовая БД не пуста или используется другим подключением.')
  const start = performance.now()
  const archive = await open(dump, 'r')
  try {
    docker(['exec', '-i', target, 'pg_restore', '--single-transaction', '--exit-on-error', '--no-owner', '--no-acl', '-U', user, '-d', database],
      { stdio: [archive.fd, 'ignore', 'ignore'] })
  } finally { await archive.close() }
  const restored = fingerprint(target)
  if (JSON.stringify(restored) !== JSON.stringify(metadata.fingerprint)) throw new Error('Содержимое восстановленной БД отличается от резервной копии.')
  console.log(JSON.stringify({ operation: 'restore', tables: restored.filter(x => x[0] !== 'sequence').length, sequences: restored.filter(x => x[0] === 'sequence').length, bytes: metadata.bytes, ms: Math.round(performance.now() - start) }))
}

const [action, directory, confirmation] = args
try {
  if (!directory || !['backup', 'restore'].includes(action)) throw new Error('Укажите backup или restore и путь к каталогу.')
  if (action === 'backup') await backup(path.resolve(directory))
  else await restore(path.resolve(directory), confirmation)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Операция резервного копирования не выполнена.')
  process.exitCode = 1
}
