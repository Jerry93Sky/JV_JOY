# Повторяемый захват Excel

Нужны Windows, настольный Microsoft Excel 16.0 с COM, Node.js 24.13.0 и две книги из [инвентаризации](WORKBOOK_INVENTORY.md). Выполняйте из корня репозитория. `$sources` должен указывать на папку с книгами. Манифест строится из зафиксированных исходных параметров, затем один и тот же вход применяется независимо в Excel и в JV Engine. Результаты Excel используются только на этапе сравнения.

```powershell
$sources = (Resolve-Path ..).Path
$scratch = Join-Path $env:TEMP ('jv-parity-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch | Out-Null
$scenarios = @(
  @{ prepare = 'prepare-f28-expanded'; compare = 'compare-f28-expanded'; label = 'expanded' },
  @{ prepare = 'prepare-line-zigzag-f28-3'; compare = 'line-zigzag-f28-3-parity'; label = 'mixed' }
)
foreach ($scenario in $scenarios) {
  $manifest = Join-Path $scratch ($scenario.label + '-manifest.json')
  $capture = Join-Path $scratch ($scenario.label + '-capture.json')
  $report = Join-Path $scratch ($scenario.label + '-report.json')
  node "tools/jv/$($scenario.prepare).mjs" $manifest
  if ($LASTEXITCODE) { throw 'Manifest failed' }
  powershell.exe -NoProfile -File tools/jv/capture-f28-expanded.ps1 -ManifestPath $manifest -OutputPath $capture -SourceDirectory $sources
  if ($LASTEXITCODE) { throw 'Excel capture failed' }
  node "tools/jv/$($scenario.compare).mjs" $capture $report
  if ($LASTEXITCODE) { throw 'Comparison failed' }
}
```

На каждый сценарий создаётся отдельная копия. Хеш оригинала сверяется до и после работы. `Workbooks.Open` вызывается без обновления ссылок, с отключёнными макросами и событиями. Перед записью проверяется, что ячейка не формульная, а перед очисткой объединённой ячейки — что выбрана её главная ячейка. После `CalculateFullRebuild` читаются значения входов и производных селекторов, затем `Formula`, `Value2`, `Text`, `NumberFormat` и ошибки Excel. Книга закрывается без сохранения.

| Категория | Значение |
| --- | --- |
| `EXACT` | Совпадение строки или точного рационального значения с точным представлением Excel binary64 |
| `NUMERICALLY_EQUIVALENT` | Рациональное значение округляется в тот же binary64 по правилу ближайшего, при ничьей — к чётному |
| `DISPLAY_MATCH` | Совпали строки вывода по поддерживаемому формату указанной ячейки |
| `MISMATCH` | Зафиксировано отличие, в том числе когда Excel ошибся, а движок выдал число |
| `UNVERIFIED` | Один выход отсутствует либо данных для строгого сравнения недостаточно |

Денежный comparator работает с неотрицательными числами. Нестандартные форматы не нормализуются произвольными допусками. Нативные ошибки Excel сохраняются отдельно от чисел. В CI выполняется повторное сравнение с записанным захватом, свежий COM-захват выполняется на Windows.
