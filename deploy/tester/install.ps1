param(
  [ValidateSet('Setup','Start','Stop','Backup','Update')][string]$Action = 'Setup',
  [string]$StateDirectory = (Join-Path $PSScriptRoot '.tester-state'),
  [string]$DockerContext,
  [ValidateRange(1024,65535)][int]$Port = 3325,
  [System.Net.IPAddress]$BindAddress = [System.Net.IPAddress]::Loopback,
  [string]$NetworkSubnet,
  [switch]$OpenBrowser
)

$ErrorActionPreference = 'Stop'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { throw 'Install Docker Desktop, start it, and run setup again.' }
if (-not $DockerContext) { $DockerContext = (& docker context show).Trim() }
$endpoint = (& docker context inspect $DockerContext --format '{{.Endpoints.docker.Host}}').Trim()
if ($LASTEXITCODE -or $endpoint -notmatch '^(npipe://|unix:///)') { throw 'Select a local Docker context.' }
function Invoke-Docker([string[]]$Arguments, [string]$Message) {
  & docker --context $DockerContext @Arguments
  if ($LASTEXITCODE -ne 0) { throw $Message }
}
$platform = Invoke-Docker @('info','--format','{{.OSType}}/{{.Architecture}}') 'Start Docker Desktop and wait for its Linux engine.'
if ($platform -notin @('linux/x86_64','linux/amd64')) { throw 'This package requires the Docker Linux x86-64 engine.' }
$compose = Join-Path $PSScriptRoot 'compose.yml'
[void][IO.Directory]::CreateDirectory($StateDirectory)
$statePath = (Resolve-Path -LiteralPath $StateDirectory).Path
$configPath = Join-Path $statePath 'tester.env'
$lock = [IO.File]::Open((Join-Path $statePath 'operation.lock'), 'OpenOrCreate', 'ReadWrite', 'None')

function New-RandomHex([int]$length) {
  $bytes = New-Object byte[] $length
  $random = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $random.GetBytes($bytes) } finally { $random.Dispose() }
  return [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function Read-Package {
  $manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw | ConvertFrom-Json
  if ($manifest.revision -cnotmatch '^[a-f0-9]{40}$' -or $manifest.image -cne "jvjoy/tester:$($manifest.revision)" -or
      $manifest.postgres -cnotmatch '^jvjoy/tester-postgres:16-[a-f0-9]{12}$' -or $manifest.archiveSha256 -cnotmatch '^[a-f0-9]{64}$' -or
      $manifest.imageId -cnotmatch '^sha256:[a-f0-9]{64}$' -or $manifest.postgresId -cnotmatch '^sha256:[a-f0-9]{64}$') { throw 'Invalid package manifest.' }
  $manifest
}

function Import-Package($manifest) {
  $tar = Join-Path $PSScriptRoot 'images.tar'
  $checksums = @{}
  foreach ($line in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'SHA256SUMS.txt')) {
    if ($line -cnotmatch '^([a-f0-9]{64})  ([a-zA-Z0-9][a-zA-Z0-9_.-]*)$' -or $checksums.ContainsKey($Matches[2])) {
      throw 'Invalid package checksum list.'
    }
    $checksums[$Matches[2]] = $Matches[1]
  }
  foreach ($required in @('images.tar','package.json','compose.yml','install.ps1','setup.bat','start.bat','stop.bat')) {
    if (-not $checksums.ContainsKey($required)) { throw "Missing package checksum: $required" }
  }
  if ($checksums['images.tar'] -cne $manifest.archiveSha256) { throw 'Image archive SHA-256 does not match the manifest.' }
  foreach ($name in $checksums.Keys) {
    $entry = Join-Path $PSScriptRoot $name
    if ((Get-FileHash -LiteralPath $entry -Algorithm SHA256).Hash.ToLowerInvariant() -cne $checksums[$name]) {
      throw "Package SHA-256 mismatch: $name"
    }
  }
  Invoke-Docker @('load','-i',$tar) 'Docker could not load the verified package. Check free disk space.'
}

function Assert-Images($manifest) {
  $raw = Invoke-Docker @('image','inspect',$manifest.image) 'Application image missing. Run Setup.'
  $app = @(ConvertFrom-Json -InputObject ($raw -join "`n"))[0]
  $databaseId = Invoke-Docker @('image','inspect','--format','{{.Id}}',$manifest.postgres) 'PostgreSQL image missing. Run Setup.'
  if ($app.Id -cne $manifest.imageId -or $app.Config.Labels.'org.opencontainers.image.revision' -cne $manifest.revision -or
      $databaseId -cne $manifest.postgresId) { throw 'Unexpected Docker image identity.' }
}

function Write-Settings($file, $settings) {
  $lines = @($settings.GetEnumerator() | Sort-Object Name | ForEach-Object { "$($_.Name)=$($_.Value)" })
  [IO.File]::WriteAllLines($file, $lines, [Text.Encoding]::ASCII)
}

function Assert-Settings($settings) {
  if ($settings.PROJECT -cnotmatch '^jv-tester-[0-9a-f]{16}$' -or
      $settings.JV_TESTER_DB_PASSWORD -cnotmatch '^[0-9a-f]{48}$' -or $settings.JV_TESTER_JWT_SECRET -cnotmatch '^[0-9a-f]{96}$' -or
      $settings.JV_TESTER_ADMIN_PASSWORD -cnotmatch '^[0-9a-f]{24}$' -or $settings.JV_TESTER_BIND -cnotmatch '^[0-9.]+$' -or
      $settings.JV_TESTER_PORT -cnotmatch '^\d{4,5}$' -or $settings.JV_TESTER_IMAGE -cnotmatch '^jvjoy/tester:[a-f0-9]{40}$' -or
      $settings.JV_TESTER_POSTGRES_IMAGE -cnotmatch '^jvjoy/tester-postgres:16-[a-f0-9]{12}$') { throw 'Tester settings are invalid. Keep the existing installation and restore its settings.' }
  if ($settings.JV_TESTER_NETWORK_SUBNET -and $settings.JV_TESTER_NETWORK_SUBNET -cnotmatch '^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})/(1[6-9]|2\d)$') {
    throw 'Select a free private IPv4 CIDR between /16 and /29.'
  }
}

function Invoke-Compose($settings, $file, [string[]]$Arguments, [string]$Message) {
  # Override inherited Compose interpolation values only in this installer process.
  foreach ($key in $settings.Keys) {
    if ($key -like 'JV_TESTER_*') { [Environment]::SetEnvironmentVariable($key,$settings[$key],'Process') }
  }
  $composeFiles = @('compose','-f',$compose)
  if ($settings.JV_TESTER_NETWORK_SUBNET) { $composeFiles += @('-f',(Join-Path $PSScriptRoot 'compose.subnet.yml')) }
  Invoke-Docker ($composeFiles + @('--env-file',$file,'-p',$settings.PROJECT) + $Arguments) $Message
}

function Start-Database($settings,$file) {
  Invoke-Compose $settings $file @('up','-d','--wait','--wait-timeout','90','postgres') 'PostgreSQL failed readiness. Check Docker and available disk space.'
}

function Start-App($settings,$file) {
  Invoke-Compose $settings $file @('up','-d','--wait','--wait-timeout','90','app') 'API failed readiness. See PRISMA_DIAGNOSTICS.md. Check the HTTP port and Docker logs.'
}

function Backup-Installation($settings,$file) {
  Invoke-Compose $settings $file @('stop','app') 'Could not stop the tester application for a consistent backup.'
  Start-Database $settings $file
  $directory = Join-Path $statePath ('backup-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-' + (New-RandomHex 4))
  [void][IO.Directory]::CreateDirectory($directory)
  $remote = '/tmp/jv-tester-' + (New-RandomHex 8) + '.dump'
  try {
    Invoke-Compose $settings $file @('exec','-T','postgres','pg_dump','-U','jvtester','-d','jvjoy_tester','-Fc','-f',$remote) 'Database backup failed.'
    Invoke-Compose $settings $file @('exec','-T','postgres','pg_restore','-l',$remote) 'Invalid database backup.' | Out-Null
    Invoke-Compose $settings $file @('cp',"postgres:$remote",(Join-Path $directory 'database.dump')) 'Could not copy the database backup.'
    Invoke-Compose $settings $file @('cp','app:/var/lib/jvjoy/uploads',(Join-Path $directory 'uploads')) 'Could not copy attachments.'
    Copy-Item -LiteralPath $file -Destination (Join-Path $directory 'tester.env')
    Write-Host "Backup saved to $directory. It contains private settings."
  } finally {
    Invoke-Compose $settings $file @('exec','-T','postgres','rm','-f',$remote) 'Could not remove the temporary dump from the tester container.'
  }
}

try {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $isNew = -not (Test-Path -LiteralPath $configPath)
  if ($isNew -and $Action -ne 'Setup') { throw 'Run Setup in this folder first.' }
  $manifest = Read-Package
  if ($isNew) {
    if ($BindAddress.AddressFamily -ne 'InterNetwork') { throw 'Only IPv4 bind addresses are supported.' }
    Import-Package $manifest
    Assert-Images $manifest
    $settings = @{
      PROJECT = 'jv-tester-' + (New-RandomHex 8); JV_TESTER_IMAGE = $manifest.image; JV_TESTER_POSTGRES_IMAGE = $manifest.postgres
      JV_TESTER_DB_PASSWORD = New-RandomHex 24; JV_TESTER_JWT_SECRET = New-RandomHex 48; JV_TESTER_ADMIN_PASSWORD = New-RandomHex 12
      JV_TESTER_BIND = $BindAddress.IPAddressToString; JV_TESTER_PORT = [string]$Port
    }
    if ($NetworkSubnet) { $settings.JV_TESTER_NETWORK_SUBNET = $NetworkSubnet }
    Assert-Settings $settings
    Write-Settings $configPath $settings
  } else { $settings = ConvertFrom-StringData ([IO.File]::ReadAllText($configPath)) }
  Assert-Settings $settings
  if (-not $isNew -and $NetworkSubnet -and $NetworkSubnet -ne $settings.JV_TESTER_NETWORK_SUBNET) {
    throw 'The subnet belongs to this installation. Use a new state directory for a different subnet.'
  }
  $pending = Join-Path $statePath 'pending-update.env'
  if ((Test-Path -LiteralPath $pending) -and $Action -notin @('Stop','Update')) { throw 'An update did not finish. Complete Update or restore from the backup before starting.' }
  if ($Action -eq 'Stop') {
    Invoke-Compose $settings $configPath @('stop','app','postgres') 'Could not stop the tester installation.'
    return
  }
  if ($Action -eq 'Backup') {
    Backup-Installation $settings $configPath
    Start-App $settings $configPath
    return
  }
  if ($settings.JV_TESTER_IMAGE -cne $manifest.image -and $Action -ne 'Update') { throw 'This package is a different revision. Use the existing package or run Update.' }
  if ($Action -eq 'Setup' -and -not $isNew) { Import-Package $manifest }
  if ($Action -eq 'Update') {
    if ($settings.JV_TESTER_POSTGRES_IMAGE -cne $manifest.postgres) { throw 'This update requires a separately rehearsed PostgreSQL image upgrade.' }
    Import-Package $manifest
    Assert-Images $manifest
    Backup-Installation $settings $configPath
    $settings.JV_TESTER_IMAGE = $manifest.image
    Write-Settings $pending $settings
    $activeFile = $pending
  } else { $activeFile = $configPath }
  Assert-Images $manifest
  Start-Database $settings $activeFile
  if ($Action -in @('Setup','Update')) {
    Invoke-Compose $settings $activeFile @('run','--rm','--no-deps','init') 'Migration or initial account setup failed. See PRISMA_DIAGNOSTICS.md.'
  }
  Start-App $settings $activeFile
  if ($Action -eq 'Update') { [IO.File]::Replace($pending,$configPath,(Join-Path $statePath ('previous-' + (New-RandomHex 8) + '.env'))) }
  $browserHost = if ($settings.JV_TESTER_BIND -eq '0.0.0.0') { '127.0.0.1' } else { $settings.JV_TESTER_BIND }
  $url = "http://${browserHost}:$($settings.JV_TESTER_PORT)"
  Write-Host ('Ready in {0:N1}s at {1}' -f $timer.Elapsed.TotalSeconds,$url)
  if ($Action -eq 'Setup') {
    Write-Host "First login: admin. Find JV_TESTER_ADMIN_PASSWORD in $configPath. A changed password takes precedence."
  }
  if ($OpenBrowser) { Start-Process $url }
} finally { $lock.Dispose() }
