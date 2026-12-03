param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Setup', 'Start', 'Stop')]
  [string]$Action,
  [switch]$OpenBrowser
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$configFile = Join-Path $root '.env.p6.local'
$stateFile = Join-Path $root 'p6-server.local'
$backend = Join-Path $root 'apps\backend'
$appPort = 3318
$dbPort = 55433
$url = "http://127.0.0.1:$appPort"
$workspace = "$url/jv/orders/new"

function Require-Command($Name, $Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) { throw $Hint }
}

function Invoke-Pnpm([string[]]$CommandArgs, [string]$Message, [switch]$Quiet) {
  $ErrorActionPreference = 'Continue'
  if ($Quiet) { & pnpm @CommandArgs *> $null } else { & pnpm @CommandArgs }
  if ($LASTEXITCODE -ne 0) { throw $Message }
}

function Get-RandomHex([int]$Size) {
  $bytes = New-Object byte[] $Size
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function Initialize-Config {
  if (Test-Path -LiteralPath $configFile) { return }
  $configText = @(
    "JV_P6_PROJECT=jv-p6-$(Get-RandomHex 8)",
    "JV_P6_DB_PASSWORD=$(Get-RandomHex 24)",
    "ADMIN_INITIAL_PASSWORD=$(Get-RandomHex 12)",
    "JWT_SECRET=$(Get-RandomHex 48)"
  )
  [IO.File]::WriteAllLines($configFile, $configText, [Text.Encoding]::ASCII)
}

function Read-Config {
  if (-not (Test-Path -LiteralPath $configFile)) { throw 'Сначала запустите setup.bat.' }
  $values = ConvertFrom-StringData ([IO.File]::ReadAllText($configFile))
  if ($values.JV_P6_PROJECT -cnotmatch '^jv-p6-[0-9a-f]{16}$' -or
      $values.JV_P6_DB_PASSWORD -cnotmatch '^[0-9a-f]{48}$' -or
      $values.ADMIN_INITIAL_PASSWORD -cnotmatch '^[0-9a-f]{24}$' -or
      $values.JWT_SECRET -cnotmatch '^[0-9a-f]{96}$') {
    throw 'Локальные настройки повреждены. Восстановите .env.p6.local из копии этой установки.'
  }
  $values
}

function Invoke-Compose([string[]]$CommandArgs, [string]$Message) {
  $ErrorActionPreference = 'Continue'
  & docker --context $dockerContext compose --env-file $configFile -f $composeFile -p $config.JV_P6_PROJECT @CommandArgs
  if ($LASTEXITCODE -ne 0) { throw $Message }
}

function Get-OwnedServer {
  if (-not (Test-Path -LiteralPath $stateFile)) { return }
  $state = Get-Content -Raw -LiteralPath $stateFile | ConvertFrom-Json
  $process = Get-Process -Id $state.id -ErrorAction SilentlyContinue
  if ($process -and $process.ProcessName -eq 'node' -and [string]$process.StartTime.ToUniversalTime().Ticks -eq $state.started) {
    $process
  }
}

function Test-Port([int]$Port) {
  $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
  $listener.ExclusiveAddressUse = $true
  try { $listener.Start() } catch { throw "Порт $Port занят или зарезервирован. Освободите его и повторите запуск." }
  finally { $listener.Stop() }
}

function Start-LocalPostgres {
  $running = Invoke-Compose @('ps', '--status', 'running', '-q', 'postgres') 'Не удалось проверить контейнер PostgreSQL.'
  if (-not $running) { Test-Port $dbPort }
  Invoke-Compose @('up', '-d', '--wait', '--wait-timeout', '90', 'postgres') 'PostgreSQL не запустилась. Проверьте Docker Desktop и порт 55433.'
  $published = Invoke-Compose @('port', 'postgres', '5432') 'Не удалось проверить адрес PostgreSQL.'
  if ($published -ne "127.0.0.1:$dbPort") { throw 'Docker вернул неожиданный адрес PostgreSQL.' }
}

$lock = $null
$started = $null
try {
  Set-Location -LiteralPath $root
  try {
    $lock = [IO.File]::Open((Join-Path $root 'p6-command.local'), 'OpenOrCreate', 'ReadWrite', 'None')
  } catch { throw 'Другая команда JV_JOY ещё выполняется. Дождитесь её завершения.' }

  if ($Action -ne 'Stop') {
    if (Get-Command git -ErrorAction SilentlyContinue) { & git --version }
    else { Write-Host 'Git не найден. Для распакованного ZIP он необязателен.' }
    Require-Command node 'Установите Node.js 24 LTS и заново откройте папку проекта.'
    Require-Command pnpm 'Установите pnpm 11, например npm install -g pnpm@11.25.0.'
    if ((& node --version) -notmatch '^v24\.') { throw 'Для этого запуска нужна Node.js 24 LTS.' }
    if ((& pnpm --version) -notmatch '^11\.') { throw 'Для этого запуска нужна pnpm 11.' }
  }

  Require-Command docker 'Установите и запустите Docker Desktop.'
  $dockerContext = & docker context show
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось определить контекст Docker.' }
  $endpoint = & docker context inspect $dockerContext --format '{{.Endpoints.docker.Host}}'
  if ($LASTEXITCODE -ne 0 -or $endpoint -notmatch '^npipe://') { throw 'Выберите локальный контекст Docker Desktop для Linux-контейнеров.' }
  $engine = & docker --context $dockerContext info --format '{{.OSType}}'
  if ($LASTEXITCODE -ne 0 -or $engine -ne 'linux') { throw 'Запустите Docker Desktop в режиме Linux-контейнеров.' }
  & docker --context $dockerContext compose version | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'В Docker Desktop недоступен Compose.' }

  if ($Action -eq 'Setup') { Initialize-Config }
  $config = Read-Config
  $composeFile = Join-Path $root 'compose.local.yml'
  $env:JV_P6_DB_PASSWORD = $config.JV_P6_DB_PASSWORD
  $server = Get-OwnedServer

  if ($Action -eq 'Stop') {
    if ($server) { Stop-Process -InputObject $server; $server.WaitForExit(10000) | Out-Null }
    Invoke-Compose @('stop', 'postgres') 'Не удалось остановить PostgreSQL.'
    Write-Host 'Приложение и локальная PostgreSQL остановлены. Данные сохранены.'
    return
  }

  if ($server) {
    if ($Action -eq 'Setup') { throw 'Сначала остановите приложение командой stop.bat.' }
    Write-Host "Приложение уже запущено: $workspace"
    if ($OpenBrowser) { Start-Process $workspace }
    return
  }
  Test-Port $appPort

  $entry = Join-Path $backend 'dist\apps\backend\src\index.js'
  if ($Action -eq 'Start' -and (-not (Test-Path -LiteralPath $entry) -or
      -not (Test-Path -LiteralPath (Join-Path $root 'apps\frontend\dist\index.html')))) {
    throw 'Сборка отсутствует. Сначала запустите setup.bat.'
  }
  if ($Action -eq 'Start') {
    $volumes = & docker --context $dockerContext volume ls --filter "label=com.docker.compose.project=$($config.JV_P6_PROJECT)" --format '{{.Name}}'
    if ($LASTEXITCODE -ne 0 -or $volumes -cnotcontains "$($config.JV_P6_PROJECT)_postgres-local") {
      throw 'Том этой установки не найден. Проверьте Docker Desktop и настройки прежней установки.'
    }
  }
  Start-LocalPostgres

  # Derive the database URL from the verified Compose service.
  $env:DATABASE_URL = "postgresql://jvlocal:$($config.JV_P6_DB_PASSWORD)@127.0.0.1:$dbPort/jvjoy_local"
  $env:JWT_SECRET = $config.JWT_SECRET
  $env:ADMIN_INITIAL_PASSWORD = $config.ADMIN_INITIAL_PASSWORD
  $env:PORT = [string]$appPort
  $env:BMS_HOST = '127.0.0.1'
  $env:FRONTEND_URL = $url

  if ($Action -eq 'Setup') {
    Invoke-Pnpm @('install', '--frozen-lockfile') 'Не удалось установить зависимости.'
    Invoke-Pnpm @('--filter', 'backend', 'db:generate') 'Не удалось создать клиент Prisma.'
    Invoke-Pnpm @('--filter', 'backend', 'exec', 'prisma', 'migrate', 'deploy') 'Не удалось применить миграции к тестовой БД P6.' -Quiet
    Invoke-Pnpm @('db:seed') 'Не удалось настроить начального пользователя.' -Quiet
    Invoke-Pnpm @('build:backend') 'Не удалось собрать сервер.'
    Invoke-Pnpm @('build:frontend') 'Не удалось собрать интерфейс.'
  }

  $started = Start-Process -FilePath (Get-Command node).Source -ArgumentList 'dist/apps/backend/src/index.js' -WorkingDirectory $backend -WindowStyle Hidden -PassThru
  @{id = $started.Id; started = [string]$started.StartTime.ToUniversalTime().Ticks} |
    ConvertTo-Json -Compress | Set-Content -LiteralPath $stateFile -Encoding ASCII

  $ready = $false
  for ($attempt = 0; $attempt -lt 30; $attempt++) {
    if ($started.HasExited) { break }
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $workspace -TimeoutSec 2
      if ($response.StatusCode -eq 200 -and -not $started.HasExited) { $ready = $true; break }
    } catch { Start-Sleep -Seconds 1 }
  }
  if (-not $ready) { throw 'Сервер не открыл редактор за отведённое время. Проверьте сборку и попробуйте снова.' }
  Write-Host "JV_JOY запущен: $workspace"
  Write-Host 'Логин admin. Начальный пароль находится в .env.p6.local, строка ADMIN_INITIAL_PASSWORD.'
  if ($OpenBrowser) {
    try { Start-Process $workspace } catch { Write-Host 'Откройте указанный адрес в браузере вручную.' }
  }
} catch {
  if ($started -and -not $started.HasExited) { Stop-Process -InputObject $started -ErrorAction SilentlyContinue }
  Write-Host "Ошибка P6: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  if ($lock) { $lock.Dispose() }
}
