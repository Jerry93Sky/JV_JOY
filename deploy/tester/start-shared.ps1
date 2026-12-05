[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$StateDirectory,
  [Parameter(Mandatory)][string]$InterfaceAlias,
  [Parameter(Mandatory)][IPAddress]$BindAddress,
  [ValidateSet('LAN','VPN')][string]$Mode = 'LAN',
  [ValidateRange(1,65535)][int]$HttpsPort = 3446,
  [string]$TlsName,
  [Parameter(Mandatory)][string]$PublicCaPath
)

$ErrorActionPreference = 'Stop'
$ip = $BindAddress.IPAddressToString
$isPrivate = $ip -match '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)'
$isOverlay = $Mode -eq 'VPN' -and $ip -match '^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.'
if (-not ($isPrivate -or $isOverlay)) { throw 'Для этого шаблона нужен внутренний IPv4 LAN или VPN.' }
if (-not (Get-NetIPAddress -InterfaceAlias $InterfaceAlias -AddressFamily IPv4 -ErrorAction Stop | Where-Object IPAddress -eq $ip)) {
  throw 'Указанный адрес не назначен выбранному интерфейсу.'
}
if (-not $TlsName) { $TlsName = $ip }
if ($TlsName -ne $ip) {
  if ($TlsName -cnotmatch '^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$') { throw 'Укажите внутреннее DNS-имя в нижнем регистре.' }
  $resolved = @([Net.Dns]::GetHostAddresses($TlsName) | ForEach-Object IPAddressToString)
  if ($resolved.Count -ne 1 -or $resolved[0] -ne $ip) { throw 'Внутреннее имя должно однозначно разрешаться в выбранный IPv4.' }
}
$settings = ConvertFrom-StringData (Get-Content -LiteralPath (Join-Path $StateDirectory 'tester.env') -Raw)
$project = $settings.PROJECT
if ($project -cnotmatch '^jv-tester-[0-9a-f]{16}$' -or $settings.JV_TESTER_BIND -ne '127.0.0.1') { throw 'Установите тестовый пакет в отдельном состоянии с HTTP на loopback.' }
$app = "$project-app-1"
$database = "$project-postgres-1"
foreach ($container in @($app,$database)) {
  $health = & docker inspect --format '{{.State.Health.Status}}' $container
  if ($LASTEXITCODE -ne 0 -or $health -ne 'healthy') { throw "Контейнер не готов: $container" }
}
$appBinding = (& docker inspect --format '{{json .HostConfig.PortBindings}}' $app | ConvertFrom-Json).'3001/tcp'
$dbBindings = & docker inspect --format '{{json .HostConfig.PortBindings}}' $database
if ($appBinding.Count -ne 1 -or $appBinding[0].HostIp -ne '127.0.0.1' -or $dbBindings -notin @('{}','null')) {
  throw 'Проверьте привязку приложения к loopback и отсутствие публикации PostgreSQL.'
}

$destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($PublicCaPath)
if ((Test-Path -LiteralPath $destination) -or -not (Test-Path -LiteralPath (Split-Path -Parent $destination) -PathType Container)) {
  throw 'Укажите новый путь для публичного CA в существующей папке.'
}
$proxy = "$project-https"
$image = 'caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0'
$config = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'Caddyfile.acceptance')).ProviderPath
$existing = & docker ps -a --filter "name=^/$proxy$" --format '{{.Names}}'
if ($LASTEXITCODE -ne 0) { throw 'Docker недоступен.' }
if ($existing) {
  $bound = (& docker inspect --format '{{json .HostConfig.PortBindings}}' $proxy | ConvertFrom-Json).'443/tcp'
  $site = & docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' $proxy | Where-Object { $_ -like 'JV_TESTER_TLS_HOST=*' }
  if ($bound.Count -ne 1 -or $bound[0].HostIp -ne $ip -or $bound[0].HostPort -ne [string]$HttpsPort -or $site -ne "JV_TESTER_TLS_HOST=$TlsName") {
    throw 'У текущего прокси другие параметры. Согласуйте его перенастройку до запуска.'
  }
  & docker start $proxy | Out-Null
} else {
  $proxyArgs = @('run','-d','--name',$proxy,'--network',"${project}_default",'--restart','unless-stopped',
    '--label','com.jvjoy.environment=isolated-tester','--publish',"${ip}:${HttpsPort}:443",
    '--env',"JV_TESTER_TLS_HOST=$TlsName",'--env',"JV_TESTER_PROJECT_MARKER=$project",
    '--mount',"type=bind,source=$config,target=/etc/caddy/Caddyfile,readonly",
    '--mount',"type=volume,source=$proxy-certs,target=/data",$image)
  & docker @proxyArgs | Out-Null
}
if ($LASTEXITCODE -ne 0) { throw 'Не удалось запустить прокси.' }
for ($attempt=0; $attempt -lt 12; $attempt++) {
  $null = & docker exec $proxy test -s /data/caddy/pki/authorities/local/root.crt
  if ($LASTEXITCODE -eq 0) { break }
  Start-Sleep -Seconds 1
}
& docker cp "${proxy}:/data/caddy/pki/authorities/local/root.crt" $destination
if ($LASTEXITCODE -ne 0) { throw 'Не удалось экспортировать публичный сертификат.' }
$origin = "https://${TlsName}:$HttpsPort"
$readiness = & curl.exe --silent --show-error --fail --connect-timeout 4 --max-time 8 --cacert $destination --ssl-revoke-best-effort "$origin/health/ready"
if ($LASTEXITCODE -ne 0 -or ($readiness | ConvertFrom-Json).status -ne 'ready') { throw 'HTTPS-прокси не прошёл проверку readiness.' }
Write-Output "${Mode}: $origin/jv/orders/new"
Get-FileHash -LiteralPath $destination -Algorithm SHA256
