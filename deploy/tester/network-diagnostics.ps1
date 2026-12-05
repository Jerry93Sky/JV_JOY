[CmdletBinding()]
param(
  [Parameter(Mandatory)][uri]$Server,
  [string]$StateDirectory,
  [string]$CaCertificate,
  [string]$ClientNetwork,
  [IPAddress]$ClientProxyAddress,
  [string]$ProxyName,
  [switch]$ClientOnly
)

$ErrorActionPreference = 'Stop'
if (-not $Server.IsAbsoluteUri -or $Server.Scheme -ne 'https' -or $Server.UserInfo -or
    $Server.AbsolutePath -ne '/' -or $Server.Query -or $Server.Fragment) {
  throw 'Укажите HTTPS origin без пути, учётных данных и параметров.'
}
$serverName = $Server.DnsSafeHost
$origin = $Server.GetLeftPart([UriPartial]::Authority)
$serverPort = $Server.Port
$caPath = if ($CaCertificate) { (Resolve-Path -LiteralPath $CaCertificate).ProviderPath }

function Write-Check([string]$Name, [string]$Result, [string]$Details) {
  Write-Output "[$Result] $Name — $Details"
}

function Get-PortState([string]$Address, [int]$Port) {
  $tcp = [Net.Sockets.TcpClient]::new()
  try {
    $task = $tcp.ConnectAsync($Address, $Port)
    if (-not $task.Wait(3500)) { return 'тайм-аут' }
    if ($tcp.Connected) { return 'доступен' }
    return 'недоступен'
  } catch { return 'недоступен' } finally { $tcp.Dispose() }
}

function Get-HttpCode([string]$Url, [string]$Certificate) {
  $args = @('--silent', '--show-error', '--connect-timeout', '4', '--max-time', '8', '--output', 'NUL', '--write-out', '%{http_code}')
  if ($Certificate) {
    $args += @('--cacert', $Certificate)
    # Caddy's internal CA does not publish an OCSP/CRL endpoint. Trust and DNS/IP validation stay enabled.
    $args += '--ssl-revoke-best-effort'
  }
  $code = & curl.exe @args $Url
  if ($LASTEXITCODE -ne 0) { return "curl exit $LASTEXITCODE" }
  return [string]$code
}

try {
  $addresses = [Net.Dns]::GetHostAddresses($serverName)
  Write-Check 'DNS / адрес сервера' 'OK' (($addresses | ForEach-Object IPAddressToString) -join ', ')
  foreach ($address in $addresses) {
    $ip = $address.IPAddressToString
    $route = Find-NetRoute -RemoteIPAddress $ip -ErrorAction SilentlyContinue |
      Where-Object { $_.PSObject.Properties.Name -contains 'NextHop' } | Select-Object -First 1
    if ($route) { Write-Check 'Маршрут' 'OK' "$ip через $($route.InterfaceAlias), next hop $($route.NextHop)" }
    else { Write-Check 'Маршрут' 'UNKNOWN' "для $ip маршрут не получен" }
    $portState = Get-PortState $ip $serverPort
    Write-Check "TCP ${ip}:$serverPort" $(if ($portState -eq 'доступен') {'OK'} else {'FAIL'}) $portState
  }
} catch { Write-Check 'DNS / маршрут' 'FAIL' $_.Exception.Message }

$ready = Get-HttpCode "$origin/health/ready" $caPath
Write-Check 'HTTPS, доверие к цепочке и совпадение DNS/IP с SAN' $(if ($ready -eq '200') {'OK'} else {'FAIL'}) "readiness: $ready"
if ($caPath) {
  $ca = [Security.Cryptography.X509Certificates.X509Certificate2]::new($caPath)
  Write-Check 'Предоставленный публичный CA' 'INFO' "$($ca.Subject), до $($ca.NotAfter.ToString('yyyy-MM-dd')), SHA-256 файла $((Get-FileHash -LiteralPath $caPath).Hash)"
}
if ($ready -eq '200') {
  $orderRoute = Get-HttpCode "$origin/jv/orders/new" $caPath
  $guard = Get-HttpCode "$origin/api/jv/orders" $caPath
  Write-Check 'JV Workspace / защита API' $(if ($orderRoute -eq '200' -and $guard -eq '401') {'OK'} else {'FAIL'}) "Workspace $orderRoute, API без авторизации $guard (ожидается 401)"
}
if ($ClientOnly) { return }
if (-not $StateDirectory) { throw 'Для проверки сервера укажите -StateDirectory либо запустите -ClientOnly.' }

# Read only the fields needed for diagnostics. Never print tester.env.
$config = Join-Path $StateDirectory 'tester.env'
$settings = @{}
Get-Content -LiteralPath $config | ForEach-Object {
  if ($_ -cmatch '^(PROJECT|JV_TESTER_PORT|JV_TESTER_IMAGE|JV_TESTER_BIND)=(.*)$') { $settings[$Matches[1]] = $Matches[2] }
}
$project = $settings.PROJECT
if ($project -cnotmatch '^jv-tester-[0-9a-f]{16}$' -or $settings.JV_TESTER_PORT -notmatch '^\d{1,5}$' -or
    $settings.JV_TESTER_IMAGE -cnotmatch '^jvjoy/tester:[0-9a-f]{40}$') { throw 'Нужна папка состояния изолированного JV tester.' }
if (-not $ProxyName) { $ProxyName = "$project-https" }
if ($ProxyName -cnotmatch ('^'+[regex]::Escape($project)+'-[a-zA-Z0-9-]+$')) { throw 'Имя прокси должно принадлежать указанному тестовому проекту.' }

foreach ($service in @("$project-app-1", "$project-postgres-1", $ProxyName)) {
  $state = & docker inspect --format '{{.State.Status}}{{if .State.Health}} / {{.State.Health.Status}}{{end}}' $service 2>$null
  $portBindings = & docker inspect --format '{{json .HostConfig.PortBindings}}' $service 2>$null
  $expected = if ($service -eq $ProxyName) { 'running' } else { 'running / healthy' }
  Write-Check $service $(if ($state -eq $expected) {'OK'} else {'FAIL'}) "$state; публикация $portBindings"
  if ($service -eq "$project-postgres-1" -and $portBindings -notin @('{}','null','')) {
    Write-Check 'PostgreSQL' 'FAIL' 'есть публикация порта на хосте'
  }
}
$loopback = Get-HttpCode "http://127.0.0.1:$($settings.JV_TESTER_PORT)/health/ready" ''
Write-Check 'Приложение на loopback' $(if ($loopback -eq '200') {'OK'} else {'FAIL'}) "readiness: $loopback"
$listeners = Get-NetTCPConnection -LocalPort $serverPort -State Listen -ErrorAction SilentlyContinue
foreach ($listener in $listeners) { Write-Check 'Прослушиваемый интерфейс' 'INFO' "$($listener.LocalAddress):$serverPort" }
foreach ($netProfile in Get-NetConnectionProfile) {
  Write-Check 'Интерфейс Windows' 'INFO' "$($netProfile.InterfaceAlias), $($netProfile.NetworkCategory), $($netProfile.IPv4Connectivity)"
}
try {
  foreach ($firewall in Get-NetFirewallProfile -PolicyStore ActiveStore) {
    Write-Check 'Windows Firewall' 'INFO' "$($firewall.Name), включён: $($firewall.Enabled), входящие по умолчанию: $($firewall.DefaultInboundAction)"
  }
  $filters = Get-NetFirewallPortFilter -PolicyStore ActiveStore -ErrorAction Stop
  $rules = $filters | Where-Object {
    $_.Protocol -in @('TCP', '6', 'Any') -and $_.LocalPort -contains [string]$serverPort
  } | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' }
  foreach ($rule in $rules) { Write-Check 'Точное входящее правило' 'INFO' "$($rule.DisplayName), $($rule.Action), $($rule.Profile)" }
  Write-Check 'Сетевая политика' 'INFO' 'Проверьте также диапазоны портов, область правил, VPN, изоляцию Wi-Fi и ACL на маршруте клиента.'
} catch { Write-Check 'Windows Firewall' 'UNKNOWN' $_.Exception.Message }

if ($ClientNetwork) {
  if ($ClientProxyAddress -and $ClientProxyAddress.AddressFamily -ne 'InterNetwork') { throw 'Для пробного маршрута нужен IPv4 прокси.' }
  $dockerArgs = @('run','--rm','--pull','never','--network',$ClientNetwork)
  if ($caPath) { $dockerArgs += @('--mount',"type=bind,source=$caPath,target=/tmp/jv-ca.crt,readonly",'-e','NODE_EXTRA_CA_CERTS=/tmp/jv-ca.crt') }
  $probeCode = @'
const https = require('node:https')
const tls = require('node:tls')
const { isIP } = require('node:net')
const site = new URL(process.argv[1])
const proxy = process.argv[2]
https.get({
  hostname: proxy || site.hostname,
  port: proxy ? 443 : (site.port || 443),
  servername: isIP(site.hostname) ? '' : site.hostname,
  checkServerIdentity: (_, cert) => tls.checkServerIdentity(site.hostname, cert),
  headers: { host: site.host },
  path: '/health/ready',
  signal: AbortSignal.timeout(6000),
}, response => { console.log(response.statusCode); response.resume() })
  .on('error', error => { console.error(error.code || error.name); process.exitCode = 1 })
'@
  $probeArgs = @($settings.JV_TESTER_IMAGE,'node','-e',$probeCode,$origin)
  if ($ClientProxyAddress) {
    $probeArgs += $ClientProxyAddress.IPAddressToString
    Write-Check 'Маршрут пробы' 'INFO' 'Проверка прокси через отдельную Docker-сеть с исходным DNS/IP сертификата.'
  }
  $probe = & docker @dockerArgs @probeArgs
  Write-Check 'Отдельная клиентская сеть Docker' $(if ($probe -eq '200') {'OK'} else {'FAIL'}) "результат: $probe"
} else { Write-Check 'Отдельная клиентская сеть Docker' 'NOT_RUN' 'для проверки укажите -ClientNetwork' }
Write-Check 'Второе физическое устройство' 'NOT_RUN' 'выполните -ClientOnly на целевом компьютере и проверьте отдельный вход через браузер'
