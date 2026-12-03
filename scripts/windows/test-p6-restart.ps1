param([Parameter(Mandatory)][string]$StateFile)
$ErrorActionPreference = 'Stop'
$config = ConvertFrom-StringData (Get-Content -Raw -LiteralPath .env.p6.local)
$expected = Get-Content -Raw -LiteralPath $StateFile | ConvertFrom-Json
$address = 'http://127.0.0.1:3318'
$container = $config.JV_P6_PROJECT + '-postgres-1'

function Read-Container($Format) {
  $value = & docker inspect --format $Format $container
  if ($LASTEXITCODE) { throw 'Unable to inspect the P6 container.' }
  $value
}

$containerId = Read-Container '{{.Id}}'
$volume = Read-Container '{{(index .Mounts 0).Name}}'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/windows/quickstart.ps1 -Action Stop
if ($LASTEXITCODE -or (Read-Container '{{.State.Status}}') -ne 'exited') { throw 'PostgreSQL still running after Stop.' }
$socket = [Net.Sockets.TcpClient]::new()
try {
  try { $socket.Connect('127.0.0.1', 3318) } catch [Net.Sockets.SocketException] {}
  if ($socket.Connected) { throw 'Application still listening after Stop.' }
} finally { $socket.Dispose() }

& powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/windows/quickstart.ps1 -Action Start
if ($LASTEXITCODE -or (Read-Container '{{.State.Health.Status}}') -ne 'healthy') { throw 'PostgreSQL did not become healthy.' }
if ((Read-Container '{{.Id}}') -ne $containerId -or (Read-Container '{{(index .Mounts 0).Name}}') -ne $volume) {
  throw 'P6 did not reuse the original container and volume.'
}

$login = Invoke-RestMethod -Uri "$address/api/auth/login" -Method Post -ContentType 'application/json' -Body (@{login='admin';password=$config.ADMIN_INITIAL_PASSWORD} | ConvertTo-Json -Compress)
if ($login.user.role -ne 'OWNER') { throw 'Unexpected owner role.' }
$headers = @{ Authorization = 'Bearer ' + $login.token }
$orderSummary = (Invoke-RestMethod -Uri "$address/api/jv/orders" -Headers $headers) | Where-Object number -eq $expected.number
if (-not $orderSummary) { throw 'The test order is missing after restart.' }
$orderApi = "$address/api/jv/orders/$($orderSummary.id)"
$order = Invoke-RestMethod -Uri $orderApi -Headers $headers
$revisions = Invoke-RestMethod -Uri "$orderApi/revisions" -Headers $headers
$snapshots = Invoke-RestMethod -Uri "$orderApi/calculation-snapshots" -Headers $headers
$snapshot = Invoke-RestMethod -Uri "$orderApi/calculation-snapshots/$($snapshots[0].id)" -Headers $headers
$documents = Invoke-RestMethod -Uri "$address/api/jv/deals/$($snapshot.input.dealId)/issued-proposals" -Headers $headers
$issued = $documents.items | Where-Object orderNumber -eq $expected.number
if ($order.draft.positions.Count -ne 7 -or $order.dealId -ne $expected.dealId -or $order.version -ne $expected.version -or $revisions.Count -ne $expected.version -or -not $issued.invoiceDraftId) {
  throw 'Restart did not preserve the order revisions, current deal, issued proposal and invoice draft.'
}
Write-Output "PASS stop and start: same container and volume, owner login, order $($order.number) version $($order.version), historic deal, issued proposal and invoice draft"
