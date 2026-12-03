# R7.3-H/I — регрессия

Исходник P6 — `c92c21b6178805d807e03a4502f9fc7470d06949`, основное изменение — `e0cc6df56f81399ad789236159fab30ee338f5d8`, обработка отказа PostgreSQL — `27552604874545cfd6ee4cad73de82be6ef6f89c`. Стенд Windows / PostgreSQL 16.15, синтетические данные и общедоступные эталоны JV из репозитория.

| Проверка | Команда или источник | Результат |
|---|---|---|
| JV Engine | `pnpm test:jv` | PASS, 206 |
| API JV | `pnpm --filter backend test:jv-api` | PASS, 16 |
| Защита ролей, формул, файлов и переходов | Тесты `userRoleSecurity`, `r71Security`, `r72Hardening`, `dealSystemSafety`, `excelImportReader` и `dealStageWorkflow` из `.github/workflows/jv-ci.yml` | PASS, 18 |
| PostgreSQL | Тесты из задания `persistence` в `.github/workflows/jv-ci.yml` | PASS, 8 в двух запусках. Локальный первоначальный отказ теста параллельной записи касался списка разрешённых лабораторных БД |
| Типы, эталоны, сборки | `pnpm typecheck:shared`, `pnpm validate:jv-fixtures`, `pnpm build:backend`, `pnpm build:frontend`, `pnpm smoke:jv-line-lab` | PASS, 55 fixtures. Vite предупреждает о чанке 927 КБ |
| Отказ PostgreSQL | Изолированный процесс на 3386 и отсутствующая БД на 55479 | PASS, /health/live 200, /health/ready 503, авторизация 503 с `DATABASE_UNAVAILABLE` и корреляцией запроса |
| Восстановление и повторное открытие | `r73-rehearsal-data.mjs upgrade` после нового запуска | PASS, документы, платежные данные проекта счёта, ревизии, формулы, вложения |
| P6 JWT после обновления | JWT выдан P6 на 3383, запрос списка JV-заказов на 3382 | PASS, 200. Роли проверяются по текущим данным |
| Chrome после обновления | `apps/frontend/scripts/test-jv-glass-off-proposal.mjs`, синтетический владелец, loopback 3382 | PASS, 4 размера окна, 3 темы, заказ, шаблон, утверждение и выпуск КП, проект счёта, 409, PDF, PARTIAL |
| Сквозной JV HTTP | `pnpm --filter frontend test:jv-order` | PASS, 7 семейств, оба профиля, редактирование и пересчёт, защита от устаревшего ответа |
| CI приложения | Workflow `JV independent engine checks` на `50b1866702a87898dc4e857add6b4daf840ef7b4` | PASS, оба задания `jv` и `persistence`. [GitHub Actions](https://github.com/Jerry93Sky/JV_JOY/actions/runs/47203610059) |

Первый CI остановился на устаревшем ожидании R3, что GUEST может открыть таблицу поставщиков. Исправленный тест подтверждает доступ на чтение без редактирования для USER и запрет раздела для GUEST, затем проверяет диалог на узком экране от OWNER. Политика приложения в этом исправлении теста не менялась.

Повторные независимые вычисления Excel для R7.3 **NOT_RUN**. Регрессия использует зафиксированные тестовые входы и результаты. Калькулятор, прайсы и коммерческий допуск F28=3 остаются в пределах предыдущей версии.
