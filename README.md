# JV_JOY — актуальная тестовая версия

JV_JOY объединяет CRM, сделки и склад BMS GlasS-light с инженерным расчётом остекления JV. Заказ проходит от параметров конструкции и раскроя до спецификации, стоимости, сохранённой версии и коммерческого предложения.

`main` — рекомендуемая ветка для тестирования BMS GlasS-light и JV. Включены **R5.7** со связью выпущенного КП и сделки и **R5.8** с проектом счёта на основании выпущенного КП.

**Статус полного переноса Excel — `PARTIAL`.** Стенд пригоден для ограниченной приёмки владельцем на подтверждённых конфигурациях. Коммерческий пилот требует отдельной приёмки. Сценарии `PARTIAL` не дают подтверждённого итога и не проходят в выпуск КП. Проект счёта сохраняется и печатается как проект. [Отчёт о статусе переноса](docs/jv/full-parity/FULL_PARITY_FINAL_REPORT.md)

## Что работает

- Рабочая область JV для Line, Zigzag, Slider L3/L5/X3/X5 и Front. Доступны адаптивный редактор до семи конструкций, BOM, трассировка, профили комплектации и розницы.
- Черновики заказов в PostgreSQL, ручное и автоматическое сохранение, история версий, шаблоны и связь со сделкой. Владелец и администратор работают в редакторе.
- Фиксация `COMPLETE`, черновик КП, сохранение условий и печать. Согласование выполняет владелец. Владелец и инженер выпускают КП и открывают его из исходной сделки.
- Проект счёта наследует подтверждённую сумму, состав и условия выпущенного КП. Сохранённые реквизиты выводятся в PDF с отметкой «ПРОЕКТ — НЕ ВЫСТАВЛЕН».
- Существующие модули BMS для лидов, сделок, клиентов, склада и расчёта систем работают рядом с JV.
- Ветка полного переноса включает отдельную линию R7 по резервному копированию и эксплуатационным проверкам и R6.1 по контролируемым версиям прайсов Line. R6.1 ограничен четырьмя редактируемыми SKU на ценовой профиль и проходит отдельную приёмку. [Эксплуатация R7](docs/r7/R7_1_OPERATIONS.md) · [Проверка R6.1](docs/r6/r6-1/R6_1_TEST_RESULTS.md)

Для первого запуска используйте [пошаговую инструкцию для тестирования](docs/jv/TESTING_LATEST.md). Ограничения собраны в [дорожной карте](ROADMAP.md) и [бэклоге UX](docs/jv/FINAL_UX_BACKLOG.md). Локальный демонстрационный Docker может использовать более раннюю версию.

## Структура

| Путь | Назначение |
| --- | --- |
| `apps/frontend` | React, TypeScript, Vite, маршруты и компоненты BMS |
| `apps/backend` | Fastify API, авторизация, Prisma и маршруты BMS/JV |
| `packages/shared/src/jv` | Независимое ядро JV, точная рациональная арифметика, правила, спецификация и trace |
| `apps/backend/src/domain/jv` | Адаптер API JV и серверные снимки справочников |
| `apps/backend/prisma` | Схема Prisma и история миграций PostgreSQL |
| `docs/jv` | Контракты, отчёты, карты формул, сценарии и результаты сравнений |
| `tools/jv` | Инструменты проверки источников, fixtures и Excel parity |

## Приёмка на Windows

Запустите Docker Desktop, распакуйте ZIP ветки P6 и откройте `setup.bat`. Для повторного запуска используйте `start.bat`, для остановки приложения и PostgreSQL — `stop.bat`. Приложение доступно по адресу [JV Workspace](http://127.0.0.1:3318/jv/orders/new).

Для первого входа укажите логин `admin` и начальный пароль из строки `ADMIN_INITIAL_PASSWORD` файла `.env.p6.local` в папке установки. Файл появится при первом запуске `setup.bat`. После смены пароля через интерфейс используйте свой новый пароль. Повторный запуск сохраняет пользователя и заказы.

[Подробная инструкция для владельца](docs/acceptance/P6_MANUAL_ACCEPTANCE.md) · [Статус P6](docs/acceptance/P6_STATUS_REPORT.md)

## Ручной запуск в PowerShell

Проверено с Node.js 24.13.0 и pnpm 11.25.0. Docker Compose поднимает отдельную PostgreSQL 16 с привязкой к локальному адресу. Backend и frontend запускаются на хосте.

```powershell
git clone --branch main https://github.com/Jerry93Sky/JV_JOY.git
cd JV_JOY
pnpm install --frozen-lockfile
$env:JV_TEST_DB_PORT = '55432'
$env:JV_TEST_DB_PASSWORD = [guid]::NewGuid().ToString('N')
docker compose -f compose.testing.yml up -d --wait
$env:DATABASE_URL = "postgresql://jvtester:$($env:JV_TEST_DB_PASSWORD)@127.0.0.1:$($env:JV_TEST_DB_PORT)/jvjoy_testing"
$env:JWT_SECRET = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$env:ADMIN_INITIAL_PASSWORD = Read-Host 'Задайте пароль для тестового пользователя admin'
pnpm --filter backend db:generate
pnpm --filter backend exec prisma migrate deploy
pnpm db:seed
New-Item -ItemType Directory -Force apps/frontend/dist | Out-Null
pnpm dev:backend
```

Уже есть тестовый том PostgreSQL? Подставьте сохранённый пароль вместо генерации нового. При использовании отдельной PostgreSQL задайте её адрес в `DATABASE_URL`. Выполняйте миграции и seed только на тестовой базе.

В другом терминале из корня запустите `pnpm dev:frontend`. Откройте [JV Workspace](http://localhost:5173/jv/orders/new) и войдите под `admin` с заданным паролем. Seed создаёт владельца один раз. Vite перенаправляет `/api` на backend на порту 3001. Для проверки документного сценария JV дополнительных сервисов не требуется.

## Проверки

Технические проверки, отдельная Windows-среда и восстановление PostgreSQL описаны в [инструкции R7.1](docs/r7/R7_1_OPERATIONS.md) и [матрице результатов](docs/r7/R7_1_TEST_RESULTS.md).

```powershell
pnpm --filter backend build
pnpm test:jv
pnpm typecheck:shared
pnpm build:frontend
pnpm validate:jv-fixtures
pnpm smoke:jv-line-lab
pnpm --filter backend test:jv-api
pnpm --filter backend test:deals
pnpm --filter frontend test:jv-browser
pnpm parity:jv-order
```

`test:jv` проверяет ядро, `test:jv-api` — HTTP-контракт JV, `test:jv-browser` — сценарии Chrome, `parity:jv-order` — сравнение с зафиксированными эталонами. Для транзакционных проверок Prisma используйте отдельную тестовую PostgreSQL и команды задания `persistence` из CI. Повторный захват эталонов требует Windows и настольного Excel 16.0. [Workflow CI](.github/workflows/jv-ci.yml) · [Excel harness](docs/jv/full-parity/EXCEL_GOLDEN_HARNESS.md)

## Excel и источники правил

Оригинальные книги `JV-комплектация 08.10.2026.xlsm` и `JV-розница 08.10.2026.xlsm` являются первоисточниками и хранятся вне Git. При необходимости укажите `JV_EXCEL_COMPLETION`, `JV_EXCEL_RETAIL` или `JV_EXCEL_SOURCE_DIR`. Для свежего пересчёта используются временные копии книг и Excel COM; сохранённый кэш не считается безусловным эталоном. JSON fixtures в Git предназначены для воспроизводимых проверок и не заменяют исходные книги.

Правила работы с источниками, чувствительными данными и расчётной логикой см. в [AGENTS.md](https://github.com/Jerry93Sky/JV_JOY/blob/main/AGENTS.md). Начальные документы движка: [контракт](https://github.com/Jerry93Sky/JV_JOY/blob/main/docs/jv/CONTRACT.md), [архитектура](https://github.com/Jerry93Sky/JV_JOY/blob/main/docs/jv/ARCHITECTURE.md), [результаты проверки этапа 0](https://github.com/Jerry93Sky/JV_JOY/blob/main/docs/jv/STAGE_0_VERIFICATION.md). Для последующих изменений используйте соответствующие `PR_*_RESULT.md` и отчёты parity.

| Семейство | Реализовано | Независимо проверено | Известные ограничения |
| --- | --- | --- | --- |
| Line | Геометрия, раскрой, BOM, работы, цена | Оба профиля, включая сценарии общего заказа | Границы и менее частые комбинации требуют проверки |
| Zigzag | Геометрия, BOM, стекло, работы, цена | Оба профиля, в том числе с Line | В Excel расходятся исходный SKU и ссылка на цену; открыты различия числовых промежуточных значений |
| Slider L3 | Геометрия, BOM, итог `M53` | Оба профиля, включая all-seven | Дополнительные комбинации створок, опций и слотов |
| Slider L5 | Геометрия, BOM, итог `M53` | Оба профиля, включая all-seven | Пять дорожек с другими конфигурациями требуют дополнительных эталонов |
| Slider X3 | Геометрия, BOM, итог `M53` | Оба профиля, включая all-seven | Дополнительные комбинации входов и ветвей материалов |
| Slider X5 | Геометрия, BOM, итог `M53` | Оба профиля, включая all-seven | Дополнительные комбинации входов и ветвей материалов |
| Front | Геометрия, раскрой, BOM, `S38`, ограниченный дверной профиль | Оба профиля, отдельные проверки B26 и двери | Свободная фурнитура и дверные комбинации, ошибка Excel в части одиночных заказов |
| Смешанные заказы | Общие ресурсы, площади, перенос цен, итог | All-seven и отдельные составы Line, Zigzag и Front | Покрытие зависит от состава и входов. `F28=3` остаётся недоступным в коммерческом API |

[Матрица покрытия](docs/jv/full-parity/COVERAGE_MATRIX.md) · [Коммерческий допуск](docs/jv/full-parity/COMMERCIAL_COVERAGE.md) · [План полного переноса](docs/jv/full-parity/IMPLEMENTATION_PLAN.md)

## Известные ограничения

Коммерческие конфигурации Front и других систем доступны в подтверждённом диапазоне. Сверку по профилям и условиям включения стекла см. в [результатах parity](docs/jv/GLASS_OFF_PARITY_RESULT.md). Полный набор конфигураций Excel и нагрузочные ограничения ещё проверяются. Из старой стадии `ASSEMBLY` нельзя однозначно восстановить прежние `CALCULATION` и `PROPOSAL`. Сопоставление исторических стадий требует отдельного решения. См. [карту миграции стадий](docs/jv/DEAL_STAGE_MIGRATION_MAPPING.md).

Исходные XLSM, архивы GlasS, базы данных, секреты и локальные настройки авторизации не входят в репозиторий.

