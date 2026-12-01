param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Setup', 'Start', 'Stop', 'Backend', 'Frontend')]
  [string]$Action
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$envFile = Join-Path $repoRoot 'apps\backend\.env'
$composeFile = Join-Path $repoRoot 'compose.local.yml'

function Stop-WithMessage([string]$Message) {
  throw $Message
}

function Require-Command([string]$Name, [string]$InstallHint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    Stop-WithMessage "$Name was not found. $InstallHint"
  }
}

function Test-Prerequisites([bool]$RequireDependencies) {
  Require-Command 'node' 'Install Node.js 24 LTS, then reopen this window.'
  Require-Command 'pnpm' 'Install pnpm 11 (for example: corepack enable, then corepack prepare pnpm@11.25.0 --activate).'
  Require-Command 'docker' 'Install Docker Desktop, start it, then reopen this window.'

  $nodeVersion = [version]((& node --version).Trim().TrimStart('v'))
  if ($nodeVersion.Major -ne 24) {
    Stop-WithMessage "This project is verified with Node.js 24.x; found $nodeVersion. Install Node.js 24 LTS."
  }
  $pnpmVersion = (& pnpm --version).Trim()
  if ($LASTEXITCODE -ne 0 -or $pnpmVersion -notmatch '^11\.') {
    Stop-WithMessage "This project is verified with pnpm 11.x; found '$pnpmVersion'. Install pnpm 11."
  }
  & docker compose version *> $null
  if ($LASTEXITCODE -ne 0) {
    Stop-WithMessage 'Docker Compose is unavailable. Update and start Docker Desktop.'
  }
  & docker info *> $null
  if ($LASTEXITCODE -ne 0) {
    Stop-WithMessage 'Docker Desktop is installed but not running. Start Docker Desktop and retry.'
  }
  if ($RequireDependencies -and -not (Test-Path (Join-Path $repoRoot 'node_modules'))) {
    Stop-WithMessage 'Dependencies are not installed. Run setup.bat first.'
  }
}

function New-RandomHex([int]$ByteCount) {
  $bytes = New-Object byte[] $ByteCount
  $generator = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $generator.GetBytes($bytes) } finally { $generator.Dispose() }
  return ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}

function New-LocalConfiguration {
  if (Test-Path $envFile) {
    Write-Host 'Keeping apps/backend/.env and its existing database credentials.' -ForegroundColor DarkCyan
    return
  }

  $dbPassword = New-RandomHex 24
  $adminPassword = New-RandomHex 12
  $jwtSecret = New-RandomHex 48
  $lines = @(
    'JV_LOCAL_DB_PORT=55433',
    "JV_LOCAL_DB_PASSWORD=$dbPassword",
    "DATABASE_URL=postgresql://jvlocal:$dbPassword@127.0.0.1:55433/jvjoy_local",
    "JWT_SECRET=$jwtSecret",
    "ADMIN_INITIAL_PASSWORD=$adminPassword",
    'PORT=3001',
    'FRONTEND_URL=http://localhost:5173'
  )
  [IO.File]::WriteAllLines($envFile, $lines, [Text.UTF8Encoding]::new($false))
  Write-Host ''
  Write-Host 'A private local configuration was created in apps/backend/.env.' -ForegroundColor Green
  Write-Host 'Initial sign-in (save this password; it is not shown again):' -ForegroundColor Yellow
  Write-Host "  Login:    admin`n  Password: $adminPassword" -ForegroundColor Yellow
  Write-Host 'The config file is ignored by Git. Keep it to preserve the same local database and login.'
  Write-Host ''
}

function Import-LocalConfiguration {
  if (-not (Test-Path $envFile)) {
    Stop-WithMessage 'Local configuration is missing. Run setup.bat first.'
  }
  foreach ($line in [IO.File]::ReadAllLines($envFile)) {
    if ($line -match '^\s*([A-Z_]+)=(.*)$') {
      [Environment]::SetEnvironmentVariable($Matches[1], $Matches[2], 'Process')
    }
  }
  foreach ($required in @('JV_LOCAL_DB_PASSWORD', 'JV_LOCAL_DB_PORT', 'DATABASE_URL', 'JWT_SECRET', 'ADMIN_INITIAL_PASSWORD')) {
    if (-not [Environment]::GetEnvironmentVariable($required, 'Process')) {
      Stop-WithMessage "apps/backend/.env is missing $required. Restore it from your backup or follow docs/jv/TESTING_LATEST.md to configure a test database."
    }
  }
}

function Invoke-Pnpm([string[]]$PnpmArgs) {
  & pnpm @PnpmArgs
  if ($LASTEXITCODE -ne 0) { Stop-WithMessage "pnpm $($PnpmArgs -join ' ') failed with exit code $LASTEXITCODE." }
}

function Start-LocalDatabase {
  Import-LocalConfiguration
  & docker compose --env-file $envFile -f $composeFile up -d --wait
  if ($LASTEXITCODE -ne 0) { Stop-WithMessage 'The local PostgreSQL container did not become healthy. Check Docker Desktop and port 55433.' }
}

function Prepare-LocalDatabase {
  Start-LocalDatabase
  Invoke-Pnpm @('--filter', 'backend', 'db:generate')
  Invoke-Pnpm @('--filter', 'backend', 'exec', 'prisma', 'migrate', 'deploy')
  Invoke-Pnpm @('db:seed')
  New-Item -ItemType Directory -Force (Join-Path $repoRoot 'apps\frontend\dist') | Out-Null
}

function Open-ApplicationWindows {
  $backendPort = Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue
  $frontendPort = Get-NetTCPConnection -LocalPort 5173 -State Listen -ErrorAction SilentlyContinue
  if ($backendPort -or $frontendPort) {
    Write-Host 'A server already listens on port 3001 or 5173. To avoid opening duplicate windows, no new app windows were started.' -ForegroundColor Yellow
    Write-Host 'If they belong to JV_JOY, open http://localhost:5173/jv/orders/new. Otherwise stop the conflicting app and retry.'
    return
  }
  Start-Process -FilePath $env:ComSpec -ArgumentList @('/k', "call `"$(Join-Path $repoRoot 'run-backend.bat')`"") -WorkingDirectory $repoRoot
  Start-Process -FilePath $env:ComSpec -ArgumentList @('/k', "call `"$(Join-Path $repoRoot 'run-frontend.bat')`"") -WorkingDirectory $repoRoot
  Start-Sleep -Seconds 3
  Start-Process 'http://localhost:5173/jv/orders/new'
  Write-Host 'JV_JOY is starting in two terminal windows. Wait for both servers, then use http://localhost:5173/jv/orders/new.' -ForegroundColor Green
}

try {
  Set-Location $repoRoot
  switch ($Action) {
    'Setup' {
      Test-Prerequisites $false
      New-LocalConfiguration
      Import-LocalConfiguration
      Invoke-Pnpm @('install', '--frozen-lockfile')
      Prepare-LocalDatabase
      Open-ApplicationWindows
    }
    'Start' {
      Test-Prerequisites $true
      Prepare-LocalDatabase
      Open-ApplicationWindows
    }
    'Stop' {
      Require-Command 'docker' 'Install and start Docker Desktop.'
      if (-not (Test-Path $envFile)) { Stop-WithMessage 'Local configuration is missing; there is no JV_JOY local database to stop.' }
      Import-LocalConfiguration
      & docker compose --env-file $envFile -f $composeFile stop postgres
      if ($LASTEXITCODE -ne 0) { Stop-WithMessage 'Could not stop the local PostgreSQL container.' }
      Write-Host 'Local PostgreSQL is stopped; its named volume and data were preserved.' -ForegroundColor Green
      Write-Host 'Stop the backend and frontend with Ctrl+C in their terminal windows.'
    }
    'Backend' {
      Import-LocalConfiguration
      Invoke-Pnpm @('dev:backend')
    }
    'Frontend' {
      Invoke-Pnpm @('dev:frontend')
    }
  }
} catch {
  Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
