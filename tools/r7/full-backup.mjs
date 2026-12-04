import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, statfs, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = await realpath(fileURLToPath(new URL('../..', import.meta.url)))
const args = process.argv.slice(2)
const profile = args[0]?.startsWith('--lab=') ? args.shift().slice(6) : 'r72'
const rehearsalRoles = { 'r73-p6': 'p6', 'r73-upgrade': 'upgrade', 'r73-rollback': 'rollback' }
const rehearsalRole = rehearsalRoles[profile]
const r61 = profile === 'r61'
if (!rehearsalRole && !r61 && profile !== 'r72') throw new Error('Неизвестный испытательный контур.')
const lab = r61 ? 'r61' : rehearsalRole ? 'r73' : 'r72'
const sourceFiles = rehearsalRole ? path.resolve(root, '../JV_JOY_R73_P6_LAB/apps/backend/uploads') : path.join(root, r61 ? 'r61-uploads.local' : 'r72-uploads.local')
const restoredFiles = path.join(root, rehearsalRole === 'rollback' ? 'r73-rollback-runtime.local/backend/uploads'
  : rehearsalRole === 'upgrade' ? 'r73-upgrade-uploads.local' : r61 ? 'r61-restored-uploads.local' : 'r72-restored-uploads.local')
const pgTool = fileURLToPath(new URL('./postgres-backup.mjs', import.meta.url))
const [action, directory, confirmation] = args
const allowedKey = /^(?:(?:deals|companies)\/[a-zA-Z0-9_-]{1,100}\/|receipts\/)[a-zA-Z0-9_-]{1,100}(?:\.[a-zA-Z0-9]{1,16})?$/

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function plainDirectory(directory) {
  const info = await lstat(directory)
  if (!info.isDirectory() || info.isSymbolicLink() || await realpath(directory) !== directory) {
    throw new Error('В дереве резервной копии обнаружена ссылка или непрямой путь.')
  }
}

async function inventory(directory, key = '') {
  const folder = key ? path.join(directory, key) : directory
  await plainDirectory(folder)
  const files = []
  for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
    const relative = key ? key + '/' + entry.name : entry.name
    const location = path.join(directory, relative)
    if (entry.isDirectory()) {
      if (!/^(?:deals|companies|receipts|(?:deals|companies)\/[a-zA-Z0-9_-]{1,100})$/.test(relative)) {
        throw new Error('Неожиданный каталог вложений.')
      }
      files.push(...await inventory(directory, relative))
      continue
    }
    if (!entry.isFile() || !allowedKey.test(relative)) throw new Error('Неожиданный файл, временная загрузка или ссылка.')
    files.push({ key: relative, bytes: (await lstat(location)).size, sha256: await digest(location) })
  }
  if (new Set(files.map(x => x.key.toLowerCase())).size !== files.length) throw new Error('Неоднозначные имена вложений.')
  return files
}

function docker(args, input) {
  const result = spawnSync('docker', ['--context', 'desktop-linux', ...args], { input, encoding: 'utf8', timeout: 600_000, maxBuffer: 8 * 1024 * 1024 })
  if (result.status !== 0) throw new Error('Не удалось проверить PostgreSQL R7.2.')
  return result.stdout.trim()
}

function references(role) {
  if (!docker(['context', 'inspect', 'desktop-linux', '--format', '{{.Endpoints.docker.Host}}']).startsWith('npipe://')) {
    throw new Error('Требуется локальный Docker Desktop для Windows.')
  }
  if (rehearsalRole && (role === 'source') !== (rehearsalRole === 'p6')) throw new Error('Роль тестовой БД не соответствует операции.')
  const container = r61 ? `jv-r61-lab-${role === 'source' ? 'postgres' : 'restore'}-1` : rehearsalRole ? 'jv-r73-lab-' + rehearsalRole : 'jv-r72-' + role
  const labels = docker(['inspect', '--format', '{{index .Config.Labels "com.jvjoy.environment"}}|{{index .Config.Labels "com.jvjoy.database-role"}}|{{.State.Health.Status}}|{{range .Mounts}}{{.Name}} {{end}}', container])
  const expected = r61 ? `r61-lab|${role}|healthy|jv-r61-lab_${role === 'source' ? 'postgres' : 'restore'}` : rehearsalRole ? `r73-lab|${rehearsalRole}|healthy|jv-r73-lab_${rehearsalRole}` : `r72|${role}|healthy|jv-r72-${role}-data`
  if (labels !== expected) throw new Error('Контейнер не принадлежит выбранному испытательному контуру.')
  const result = docker(['exec', '-i', container, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
    '-U', r61 ? 'r61lab' : rehearsalRole ? 'r73lab' : 'r72test', '-d', r61 ? 'jv_r61_lab' : rehearsalRole ? 'jv_r73_lab' : 'jv_r72'], `
SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid();
SELECT coalesce(json_agg(u ORDER BY u),'[]') FROM (
  SELECT url AS u FROM "DealFile"
  UNION SELECT url FROM "CompanyFile"
  UNION SELECT "photoUrl" FROM "Receipt"
  UNION SELECT "invoiceUrl" FROM "Deal"
  UNION SELECT "glassDrawingUrl" FROM "Deal"
  UNION SELECT url FROM "CommercialProposal"
) refs WHERE u LIKE '/uploads/%';
`)
  const [active, urls] = result.split(/\r?\n/)
  if (active !== '0') throw new Error('Остановите приложение R7.2 и завершите другие подключения к целевой БД.')
  return JSON.parse(urls).map(url => url.slice('/uploads/'.length))
}

async function assertOffline(port) {
  await new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(1500)
    socket.once('connect', () => { socket.destroy(); reject(new Error('Перед операцией остановите API R7.2.')) })
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Невозможно подтвердить остановку API.')) })
    socket.once('error', error => error.code === 'ECONNREFUSED' ? resolve() : reject(error))
  })
}

function compare(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Реестр файлов или контрольные суммы изменились.')
}

function verifyLinks(files, links) {
  const keys = new Set(files.map(x => x.key))
  if (links.some(link => !keys.has(link))) throw new Error('В копии отсутствует вложение, указанное в PostgreSQL.')
}

async function copyTree(from, to, files) {
  const capacity = await statfs(path.dirname(to), { bigint: true })
  const needed = files.reduce((total, file) => total + BigInt(file.bytes), 0n)
  if (capacity.bavail * capacity.bsize < needed) throw new Error('Недостаточно места для файловых вложений.')
  await mkdir(to)
  for (const { key } of files) {
    const target = path.join(to, key)
    await mkdir(path.dirname(target), { recursive: true })
    await copyFile(path.join(from, key), target)
  }
  compare(await inventory(to), files)
}

function postgres(action, location) {
  return JSON.parse(execFileSync(process.execPath, [pgTool, '--lab=' + profile, action, location, `--confirm-new-${lab}-restore`], { encoding: 'utf8' }))
}

async function backup(destination) {
  const port = r61 ? 3388 : rehearsalRole ? 3381 : 3375
  await assertOffline(port)
  const links = references('source')
  const files = await inventory(sourceFiles)
  verifyLinks(files, links)
  await mkdir(destination, { recursive: true })
  await plainDirectory(destination)
  const relative = path.relative(root, destination)
  if (relative === '' || (!path.isAbsolute(relative) && !relative.startsWith('..' + path.sep) && relative !== '..')) {
    throw new Error('Каталог резервных копий должен быть вне worktree.')
  }
  const staging = await mkdtemp(path.join(destination, `.${lab}-partial-`))
  await copyTree(sourceFiles, path.join(staging, 'uploads'), files)
  const database = postgres('backup', staging)
  const dbFolder = path.basename(database.archive)
  const dbManifestSha256 = await digest(path.join(staging, dbFolder, 'manifest.json'))
  await assertOffline(port)
  compare(references('source'), links)
  compare(await inventory(sourceFiles), files)
  const id = `${lab}-full-` + randomUUID()
  const manifest = { format: 1, id, createdAt: new Date().toISOString(), appCommit: database.appCommit,
    integrity: 'FILE_HASHES_AND_DB_FINGERPRINT_CHECKED', database: dbFolder, dbManifestSha256, links, files }
  await writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  const archive = path.join(destination, id)
  await rename(staging, archive)
  console.log(JSON.stringify({ operation: 'backup', archive, database: database.bytes, files: files.length, linkedFiles: links.length,
    fileBytes: files.reduce((total, file) => total + file.bytes, 0), manifestSha256: await digest(path.join(archive, 'manifest.json')) }))
}

async function restore(archive) {
  if (confirmation !== `--confirm-new-${lab}-restore`) throw new Error(`Введите --confirm-new-${lab}-restore для пустого тестового стенда.`)
  await assertOffline(r61 ? 3389 : rehearsalRole === 'rollback' ? 3383 : rehearsalRole === 'upgrade' ? 3382 : 3376)
  await plainDirectory(archive)
  const manifest = JSON.parse(await readFile(path.join(archive, 'manifest.json'), 'utf8'))
  if (manifest.format !== 1 || manifest.integrity !== 'FILE_HASHES_AND_DB_FINGERPRINT_CHECKED'
    || !new RegExp(`^${lab}-full-[a-f0-9-]{36}$`).test(manifest.id)
    || !new RegExp(`^${lab}-postgres-[a-f0-9-]{36}$`).test(manifest.database)) {
    throw new Error('Неизвестный формат копии.')
  }
  const dbFolder = path.join(archive, manifest.database)
  await plainDirectory(dbFolder)
  for (const file of [path.join(archive, 'manifest.json'), path.join(dbFolder, 'manifest.json'), path.join(dbFolder, 'database.dump')]) {
    if (!(await lstat(file)).isFile()) throw new Error('В архиве PostgreSQL обнаружена ссылка или подменённый файл.')
  }
  if (await digest(path.join(dbFolder, 'manifest.json')) !== manifest.dbManifestSha256) throw new Error('Контрольная сумма манифеста PostgreSQL изменилась.')
  const from = path.join(archive, 'uploads')
  const files = await inventory(from)
  compare(files, manifest.files)
  verifyLinks(files, manifest.links)
  await lstat(restoredFiles).then(() => { throw new Error('Каталог восстановления уже существует.') }, error => {
    if (error.code !== 'ENOENT') throw error
  })
  await mkdir(path.dirname(restoredFiles), { recursive: true })
  await plainDirectory(path.dirname(restoredFiles))
  const staged = await mkdtemp(path.join(root, `${lab}-restore-stage.local-`))
  const uploadPath = path.join(staged, 'uploads')
  await copyTree(from, uploadPath, files)
  const database = postgres('restore', dbFolder)
  compare(references('restore'), manifest.links)
  await rename(uploadPath, restoredFiles)
  console.log(JSON.stringify({ operation: 'restore', ...database, files: files.length, linkedFiles: manifest.links.length }))
}

try {
  if (!directory || !['backup', 'restore'].includes(action)) throw new Error('Укажите backup или restore и путь к архиву.')
  const start = performance.now()
  await (action === 'backup' ? backup(path.resolve(directory)) : restore(path.resolve(directory)))
  console.log(JSON.stringify({ operation: action, elapsedMs: Math.round(performance.now() - start) }))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Операция резервного копирования не выполнена.')
  process.exitCode = 1
}
