# Как воспроизвести эталоны

Нужны Node 24, Python 3.11+ с `openpyxl==3.1.5` для инвентаризации, Windows Excel 16.0 для свежего COM-захвата. Подготовьте папку с проверенными копиями двух XLSM. Выполняйте команды из корня репозитория. Сырые JSON и книги остаются локально. Публикуемый отчёт содержит формулы, выбранные технические и контрольные значения, а полные прайсы и коммерческие документы остаются в источнике.

```powershell
$copies = (Resolve-Path ..).Path
$work = Join-Path $env:TEMP ('jv-ema-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $work | Out-Null
py -X utf8 tools/jv/master-audit-inventory.py $copies $work
node tools/jv/prepare-master-audit.mjs (Join-Path $work 'manifest.json')
powershell.exe -NoProfile -File tools/jv/capture-f28-expanded.ps1 -ManifestPath (Join-Path $work 'manifest.json') -OutputPath (Join-Path $work 'capture.json') -SourceDirectory $copies
node tools/jv/master-audit-engine.mjs (Join-Path $work 'engine.json')
py -X utf8 tools/jv/master-audit-reference.py (Join-Path $work 'manifest.json') (Join-Path $work 'capture.json') (Join-Path $work 'engine.json') (Join-Path $work 'GOLDEN_DATASET.json')
py -X utf8 tools/jv/test-master-audit.py
```

У каждой записи есть устойчивый ID, профиль, SHA‑256 источника, версия Excel, метод пересчёта и граница независимого расчёта. У математических примеров отдельные ID правил, точные дроби и статус в [реестре правил](CORRECTIONS.json). В `excelCases` сравниваются исходный Excel, независимый эталон и JV Engine там, где он отдаёт соответствующий показатель. В `syntheticCases` проверяются граничные условия правил. Эталоны испытаний модели не заменяют зафиксированные наблюдения исходного Excel.

`EXACT` требует равенства рациональной величины числу Excel. `SAME_BINARY64` означает совпадение после преобразования независимой дроби в binary64. `DIFFERENT_BINARY64` сохраняет отличие, `SOURCE_ERROR` сохраняет нативную ошибку. Для геометрии также есть побитовое воспроизведение порядка Excel. Для денежных выводов фиксируется исходный `Text` и `NumberFormat`; политика округления для расчётного документа требует отдельного правила. [Данные](GOLDEN_DATASET.json)

## Excel First · нативное воспроизведение

Требуется исследовательская Windows с Excel 16.0 и неизменёнными исходными книгами в родительской папке репозитория. Все приватные файлы создаются вне рабочей копии. В варианте с подстановкой Excel меняет три ранее битых выражения только в отдельной временной копии. Скрипт проверяет SHA-256 исходных XLSM до и после.

```powershell
$probeDir = New-Item -ItemType Directory -Force (Join-Path $env:TEMP 'jv-excel-first')
$manifest = Join-Path $probeDir.FullName 'manifest.json'
$capture = Join-Path $probeDir.FullName 'capture.private.json'
$engine = Join-Path $probeDir.FullName 'engine.private.json'
node tools/jv/prepare-excel-first.mjs $manifest
& tools/jv/capture-f28-expanded.ps1 -ManifestPath $manifest -OutputPath $capture -AllowPrmResearchIntervention
node tools/jv/excel-first-engine.mjs $capture $engine
python tools/jv/excel-first-reference.py $manifest $capture $engine docs/jv/excel-mathematical-model/EXCEL_FIRST_GOLDEN.json
```

Excel First сохраняет технические входы, геометрию, Formula, Value2, Text и NumberFormat проверенных геометрических ячеек. Денежные сравнения публикуются как статусы и расстояние ULP. Воспроизведение стоимости требует локальной выгрузки. Linux для публичного переисполнения геометрии использует `python3 tools/jv/test-master-audit.py` без Office. Исходная модель и проверяемые предложения об исправлении имеют отдельные статусы и результаты. [Новый эталонный набор](EXCEL_FIRST_GOLDEN.json)

### Аксессуары заказа

Продолжение предыдущего PowerShell-блока. Полный нативный прогон добавляет 14 сценариев с четырьмя индексами активной проверки, двумя индексами за границей типа и контрольным вариантом монтажа.

```powershell
$accessoryManifest = Join-Path $probeDir.FullName 'accessories-manifest.json'
$accessoryCapture = Join-Path $probeDir.FullName 'accessories.private.json'
node tools/jv/prepare-excel-first.mjs $accessoryManifest --accessories
& tools/jv/capture-f28-expanded.ps1 -ManifestPath $accessoryManifest -OutputPath $accessoryCapture
python tools/jv/excel-first-reference.py $manifest $capture $engine docs/jv/excel-mathematical-model/EXCEL_FIRST_GOLDEN.json --accessories $accessoryManifest $accessoryCapture ..
```

[Модель аксессуаров](ORDER_ACCESSORIES_MODEL.md)
