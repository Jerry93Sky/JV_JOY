# R7.2 — Проверочная матрица

PASS относится к указанному локальному запуску. GitHub Actions публикуется для HEAD Draft PR #31. Точные значения JV проверялись сохранёнными Excel parity fixtures. Нового пересчёта Excel для этого этапа не выполнялось.

| ID | Тест | Коммит | Среда | Статус | Доказательство |
|---|---|---|---|---|---|
| A1 | JWT, 429, подпись, отзыв, роли | R7.2 тестируемое дерево | Fastify inject, Windows | PASS | 32 API/безопасность/CRM теста |
| A2 | Audit production | `9e67c10` lockfile | pnpm 11 | PASS для Critical | 0 Critical, 68 High. [Реестр](R7_2_SECURITY_REPORT.md) |
| B1 | Вложения, права, прямая ссылка, размер | R7.2 тестируемое дерево | Chrome 158, HTTP, PostgreSQL 16 | PASS | `apps/frontend/scripts/test-r72-files.mjs`, 8 параллельных скачиваний, 20 и 51 МиБ |
| C1 | Полный backup/restore | `9e67c108265a9d19a7b3a29f6223d2f0064372e9` | R7.2 source / restore | PASS | 46 таблиц, 3 последовательности, 15 файлов и связей |
| C2 | API восстановленной копии | `9e67c10` | API 3376 | PASS | SHA всех 15 файлов, 2 сделки, 2 версии, КП, проект счёта |
| D1 | Read-only preflight и безопасные численные векторы | `9e67c10` | PostgreSQL restore и unit | PASS | 6 синтетических формул, 4 намеренных отклонения |
| D2 | Формулы заказчиков | — | Копия P6 вне испытаний | NOT_RUN | Нет разрешённой копии данных |
| E1 | Синхронно и workers 2/4, COMPLETE/PARTIAL, оба профиля, trace | `c6278bb5861390aa965c38ab14370ee47d0dfc99` | HTTP 3377 / отдельная PostgreSQL | PASS | Полный DTO и trace 6 710 шагов на конфигурацию |
| E2 | Очередь, отмена, timeout | `c6278bb` | HTTP и прямой тест пула | PASS | 18 × 503, отмена, следующий расчёт успешен |
| F1 | 90 с и перезапуск backend под нагрузкой | `c6278bb` | HTTP 3377 | PASS | Версия 11 сохранена, конфликт 409, файл читается |
| F2 | Продолжительная память, смешанная нагрузка целевого стенда | — | — | NOT_RUN | Исходного профиля нагрузки нет. Рост RSS требует длительной проверки |
| H1 | JV Engine, typecheck, fixtures, SSR | R7.2 тестируемое дерево | Node.js 24 | PASS | 206 JV, 55 fixtures, TypeScript, SSR |
| H2 | PostgreSQL integration | `9e67c10` код без отчётов | R7.2 source | PASS | 7 тестов, включая конкуренцию и согласование |
| H3 | Browser/HTTP JV | R7.2 тестируемое дерево | Chrome, Fastify | PASS | 7 семейств, BOM, trace, оба профиля, COMPLETE/PARTIAL |
| H4 | Коммерческий путь P6 | R7.2 тестируемое дерево | Chrome и отдельная база R7.2 | PASS | Клиент, сделка, заказ, ревизии, согласование, выпуск, проект счёта, 409 |
| H5 | Backend/frontend builds | R7.2 тестируемое дерево | Windows | PASS | TypeScript и Vite. Предупреждение JS > 500 КБ |
| H6 | CI Draft PR #31 | HEAD PR | GitHub Actions | См. CI | [Проверки PR #31](https://github.com/Jerry93Sky/JV_JOY/pull/31/checks) |
