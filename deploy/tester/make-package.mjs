import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'

const [revision, sourceDatabase, output] = process.argv.slice(2)
if (!/^[a-f0-9]{40}$/.test(revision ?? '') || !sourceDatabase || !output) {
  throw new Error('Usage: node deploy/tester/make-package.mjs REVISION POSTGRES_IMAGE OUTPUT_DIRECTORY')
}
const docker = (...args) => execFileSync('docker', args, {encoding:'utf8'}).trim()
const image = `jvjoy/tester:${revision}`
const postgresId = docker('image','inspect','--format','{{.Id}}',sourceDatabase)
const postgres = `jvjoy/tester-postgres:16-${postgresId.slice(7,19)}`
const imageId = docker('image','inspect','--format','{{.Id}}',image)
if (docker('image','inspect','--format','{{index .Config.Labels "org.opencontainers.image.revision"}}',image) !== revision) {
  throw new Error('Application image revision label mismatch')
}
docker('tag',sourceDatabase,postgres)
const directory = resolve(output)
await mkdir(directory, {recursive:true})
const archive = join(directory,'images.tar')
docker('save','-o',archive,image,postgres)
async function hash(path) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}
await writeFile(join(directory,'package.json'), JSON.stringify({revision,image,imageId,postgres,postgresId,archiveSha256:await hash(archive)},null,2)+'\n')
const files = ['compose.yml','compose.subnet.yml','install.ps1','setup.bat','start.bat','stop.bat','Caddyfile.acceptance','network-diagnostics.ps1','start-shared.ps1','verify-backup.ps1']
for (const name of files) await copyFile(new URL(name,import.meta.url),join(directory,name))
for (const name of ['USER_GUIDE.md','PRISMA_DIAGNOSTICS.md','WINDOWS_INSTALLATION.md']) {
  await copyFile(new URL(`../../docs/delivery-performance/${name}`,import.meta.url),join(directory,name))
  files.push(name)
}
for (const name of ['TESTER_QUICK_GUIDE_RU.md','SERVER_DEPLOYMENT.md','REMOTE_CLIENT_ACCEPTANCE.md','UPGRADE_REHEARSAL.md']) {
  await copyFile(new URL(`../../docs/delivery-performance/p2/${name}`,import.meta.url),join(directory,name))
  files.push(name)
}
const sums = await Promise.all(['images.tar','package.json',...files].map(async name => `${await hash(join(directory,name))}  ${name}`))
await writeFile(join(directory,'SHA256SUMS.txt'), sums.join('\n')+'\n')
