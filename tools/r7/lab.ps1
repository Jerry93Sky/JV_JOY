param(
  [Parameter(Mandatory)]
  [ValidateSet('Init', 'InitRestore', 'Migrate', 'Start')]
  [string]$Action
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$settings = Join-Path $root 'r71.env.local'
$context = 'desktop-linux'

function Invoke-WorkspacePnpm([string[]]$CommandArgs, [string]$Message, [switch]$Quiet) {
  $ErrorActionPreference = 'Continue'
  if ($Quiet) { & pnpm @CommandArgs *> $null } else { & pnpm @CommandArgs }
  if ($LASTEXITCODE -ne 0) { throw $Message }
}

function New-Database([string]$Role, [string]$Password) {
  $ErrorActionPreference = 'Continue'
  $container = "jv-r71-$Role"
  $port = if ($Role -eq 'source') { @('--publish', '127.0.0.1:55471:5432') } else { @() }
  $env:POSTGRES_PASSWORD = $Password
  try {
    & docker --context $context run -d --name $container --label 'com.jvjoy.environment=r71' --label "com.jvjoy.database-role=$Role" --env 'POSTGRES_USER=r71test' --env 'POSTGRES_DB=jv_r71' --env POSTGRES_PASSWORD @port --mount "type=volume,source=$container-data,target=/var/lib/postgresql/data" --health-cmd 'pg_isready -U r71test -d jv_r71' --health-interval 2s --health-retries 25 postgres:16-alpine
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось создать отдельный контейнер R7.1.' }
  } finally { Remove-Item Env:POSTGRES_PASSWORD }
}

Set-Location -LiteralPath $root
$hostEndpoint = & docker context inspect $context --format '{{.Endpoints.docker.Host}}'
if ($LASTEXITCODE -ne 0 -or $hostEndpoint -notmatch '^npipe://') { throw 'Требуется локальный Docker Desktop.' }

if ($Action -eq 'Init') {
  if (Test-Path -LiteralPath $settings) { throw 'Настройки R7.1 уже существуют. Для прежней установки используйте Migrate или Start.' }
  $existing = & docker --context $context ps -a -q --filter 'name=^/jv-r71-source$'
  $volume = & docker --context $context volume ls -q --filter 'name=^jv-r71-source-data$'
  if ($existing -or $volume) { throw 'Контейнер или том R7.1 уже существует. Восстановите файл его настроек.' }
  $config = @{
    USER='r71test'; DB='jv_r71'; DB_PORT=55471; API_PORT=3371;
    POSTGRES_PASSWORD=[guid]::NewGuid().ToString('N');
    JWT_SECRET=[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N');
    ADMIN_INITIAL_PASSWORD=[guid]::NewGuid().ToString('N')
  }
  $config | ConvertTo-Json | Set-Content -LiteralPath $settings -Encoding ASCII
  New-Database source $config.POSTGRES_PASSWORD
  return
}

if ($Action -eq 'InitRestore') {
  $existing = & docker --context $context ps -a -q --filter 'name=^/jv-r71-restore$'
  $volume = & docker --context $context volume ls -q --filter 'name=^jv-r71-restore-data$'
  if ($existing -or $volume) { throw 'Тестовый контейнер или том восстановления уже существует.' }
  New-Database restore ([guid]::NewGuid().ToString('N'))
  return
}

$config = Get-Content -Raw -LiteralPath $settings | ConvertFrom-Json
$labels = & docker --context $context inspect --format '{{json .Config.Labels}}' jv-r71-source | ConvertFrom-Json
$health = & docker --context $context inspect --format '{{.State.Health.Status}}' jv-r71-source
$volume = & docker --context $context inspect --format '{{range .Mounts}}{{.Name}}{{end}}' jv-r71-source
if ($LASTEXITCODE -ne 0 -or $labels.'com.jvjoy.environment' -ne 'r71' -or
    $labels.'com.jvjoy.database-role' -ne 'source' -or $health -ne 'healthy' -or $volume -ne 'jv-r71-source-data') {
  throw 'Не найдена здоровая изолированная база R7.1.'
}
$binding = & docker --context $context port jv-r71-source 5432
if ($LASTEXITCODE -ne 0 -or $binding -ne '127.0.0.1:55471') { throw 'Неожиданный порт PostgreSQL R7.1.' }
if ($config.POSTGRES_PASSWORD -cnotmatch '^[a-f0-9]{32}$' -or $config.JWT_SECRET -cnotmatch '^[a-f0-9]{64}$' -or $config.ADMIN_INITIAL_PASSWORD -cnotmatch '^[a-f0-9]{32}$') {
  throw 'Локальные настройки R7.1 не прошли проверку.'
}

$env:DATABASE_URL = 'postgresql://r71test:' + $config.POSTGRES_PASSWORD + '@127.0.0.1:55471/jv_r71'
$env:JWT_SECRET = $config.JWT_SECRET
$env:ADMIN_INITIAL_PASSWORD = $config.ADMIN_INITIAL_PASSWORD
$env:BMS_HOST = '127.0.0.1'
$env:PORT = '3371'
$env:FRONTEND_URL = 'http://127.0.0.1:3371'

if ($Action -eq 'Migrate') {
  Invoke-WorkspacePnpm @('install', '--frozen-lockfile') 'Не удалось установить зависимости.'
  Invoke-WorkspacePnpm @('--filter','backend','db:generate') 'Не удалось сгенерировать Prisma.'
  Invoke-WorkspacePnpm @('--filter','backend','exec','prisma','migrate','deploy') 'Не удалось применить миграции R7.1.' -Quiet
  Invoke-WorkspacePnpm @('db:seed') 'Не удалось настроить начального пользователя.' -Quiet
  Invoke-WorkspacePnpm @('build:backend') 'Не удалось собрать backend.'
  Invoke-WorkspacePnpm @('build:frontend') 'Не удалось собрать frontend.'
  return
}

Set-Location -LiteralPath (Join-Path $root 'apps\backend')
& node dist/apps/backend/src/index.js
exit $LASTEXITCODE
