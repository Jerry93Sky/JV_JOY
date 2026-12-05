[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$StateDirectory,
  [Parameter(Mandatory)][string]$BackupDirectory
)

$ErrorActionPreference = 'Stop'
$state = ConvertFrom-StringData (Get-Content -LiteralPath (Join-Path $StateDirectory 'tester.env') -Raw)
$backup = ConvertFrom-StringData (Get-Content -LiteralPath (Join-Path $BackupDirectory 'tester.env') -Raw)
if ($state.PROJECT -cnotmatch '^jv-tester-[0-9a-f]{16}$' -or $state.PROJECT -cne $backup.PROJECT) {
  throw 'Укажите резервную копию указанной изолированной тестовой установки.'
}
$database = $state.PROJECT+'-postgres-1'
$label = & docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' $database
if ($LASTEXITCODE -ne 0 -or $label -cne $state.PROJECT) { throw 'PostgreSQL не принадлежит указанному проекту.' }
$null = Get-Item -LiteralPath (Join-Path $BackupDirectory 'uploads') -ErrorAction Stop
$dump = (Resolve-Path -LiteralPath (Join-Path $BackupDirectory 'database.dump')).ProviderPath
$suffix = [guid]::NewGuid().ToString('N').Substring(0,12)
$restoreDb = 'jvjoy_tester_restore_'+$suffix
$remoteDump = "/tmp/$restoreDb.dump"
function Pg([string[]]$Arguments) {
  & docker exec $database @Arguments
  if ($LASTEXITCODE -ne 0) { throw 'Команда проверки PostgreSQL завершилась с ошибкой.' }
}

& docker cp $dump "${database}:$remoteDump"
if ($LASTEXITCODE -ne 0) { throw 'Не удалось передать дамп в контейнер.' }
try {
  Pg @('createdb','-U','jvtester','-T','template0',$restoreDb)
  Pg @('pg_restore','--exit-on-error','--single-transaction','--no-owner','-U','jvtester','-d',$restoreDb,$remoteDump)
  $query = @'
SELECT json_build_object(
 'contacts', (SELECT count(*) FROM "Contact"), 'companies', (SELECT count(*) FROM "Company"),
 'deals', (SELECT count(*) FROM "Deal"), 'orders', (SELECT count(*) FROM "JvOrder"),
 'revisions', (SELECT count(*) FROM "JvOrderRevision"), 'attachments', (SELECT count(*) FROM "CompanyFile"),
 'snapshots', (SELECT count(*) FROM "JvCalculationSnapshot"), 'proposals', (SELECT count(*) FROM "JvProposalDraft"),
 'issued', (SELECT count(*) FROM "JvProposalIssue"), 'invoices', (SELECT count(*) FROM "JvInvoiceDraft"),
 'snapshotDigest', (SELECT md5(coalesce(string_agg("contentSha256",'' ORDER BY id),'')) FROM "JvCalculationSnapshot"),
 'proposalDigest', (SELECT md5(coalesce(string_agg("contentSha256",'' ORDER BY id),'')) FROM "JvProposalDraft"),
 'issuedDigest', (SELECT md5(coalesce(string_agg("contentSha256",'' ORDER BY "proposalId"),'')) FROM "JvProposalIssue"),
 'invoiceDigest', (SELECT md5(coalesce(string_agg("contentSha256",'' ORDER BY id),'')) FROM "JvInvoiceDraft")
);
'@
  $restored = Pg @('psql','-XAt','-v','ON_ERROR_STOP=1','-U','jvtester','-d',$restoreDb,'-c',$query)
  $source = Pg @('psql','-XAt','-v','ON_ERROR_STOP=1','-U','jvtester','-d','jvjoy_tester','-c',$query)
  if ($restored -cne $source) { throw 'Резервная и текущая базы различаются. Сравнение выполняется сразу после снятия копии до новых записей.' }
  $uploads = @(Get-ChildItem -LiteralPath (Join-Path $BackupDirectory 'uploads') -File -Recurse)
  $summary = $restored | ConvertFrom-Json
  if ($summary.attachments -gt 0 -and $uploads.Count -eq 0) { throw 'В архиве отсутствуют файлы вложений.' }
  [ordered]@{
    restoredDatabase=$restoreDb; rowsAndDocumentDigestsMatch=$true
    counts=($summary | Select-Object contacts,companies,deals,orders,revisions,attachments,snapshots,proposals,issued,invoices)
    backupFiles=$uploads.Count
    sha256=(Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash
  } | ConvertTo-Json -Depth 3
} finally {
  Pg @('rm','-f',$remoteDump)
}
