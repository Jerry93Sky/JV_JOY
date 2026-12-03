# R7.3 — HTTP-зависимости

База ветки `codex/r7-3-http-access` — `f81d4fc5ae91e98506c7c9149f86db8c7f7f06a7` из Draft PR #31. Проверки выполнены на Node.js 24.13.0 и pnpm 11.25.0, в отдельном worktree и отдельной PostgreSQL 16. P6 не участвовала в испытаниях.

| Цепочка | Что изменено | Путь в приложении |
|---|---|---|
| Fastify и router | Fastify 4.29.1 → 5.12.8, find-my-way 9.10.2 | Регистрация маршрутов и HTTP-запросы |
| Fastify plugins | cookie 11.1.5, cors 11.4.3, multipart 10.1.9, static 11.0.0 | Сессии, OPTIONS, защищённые загрузки, статика frontend |
| Парсер multipart | `@fastify/multipart>@fastify/busboy` → 3.2.7 | Потоковое чтение прикрепляемых файлов |
| Схемы Fastify | `ajv>fast-uri` → 3.1.9, ветка 4.x Fastify остаётся на 4.2.4 | Валидация и сериализация Fastify |
| Прикладная валидация | Zod 4.6.7 в backend и frontend | Типизированные тела HTTP-запросов |
| Браузер | Axios 1.22.0 и React Router DOM 7.18.7 | Запросы API, авторизация вложений и навигация |

Два overrides ограничены владельцами зависимостей и оставляют major транзитивных пакетов прежним. Убран override, относившийся к Fastify 4. Error handler учитывает `unknown` в Fastify 5, корреляция и безопасные ответы сохранены. Навигация Vite в разработке использует TypeScript-экспорты shared без одноимённых исторических JavaScript-копий. SSR тестов выбирает ESM React Router через `module-sync`. Типизация frontend явно включает ES2021 API, которые уже используются в shared.

[Миграция Fastify 5](https://fastify.dev/docs/latest/Guides/Migration-Guide-V5/) · [Advisory multipart](https://github.com/advisories/GHSA-x8mw-p69m-v3mx) · [Advisory роутера Fastify](https://github.com/advisories/GHSA-c96f-x56v-gq3h) · [Advisory React Router](https://github.com/advisories/GHSA-x8j4-g9rr-8j87) · [Advisory Zod](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)

## Аудит этапа 1

Актуальные результаты после обновления импортёра и CSS-цепочки приведены в [аудите этапа 2](R7_3_DEPENDENCY_AUDIT.md).

| Уровень | R7.2 | R7.3 |
|---|---:|---:|
| Critical | 0 | 0 |
| High | 68 | 23 |
| Moderate | 51 | 13 |
| Low | 9 | 3 |

High исчезли из используемых путей Fastify, static, Busboy, find-my-way, fast-uri, Axios, React Router и Zod. `pnpm audit --prod` по-прежнему завершается с ненулевым кодом для всего монорепозитория. Все оставшиеся High в выводе группируются следующим образом.

| Где остаются High | Записей | Проверенная достижимость |
|---|---:|---|
| `@xmldom/xmldom` | 14 | Используется отдельным импортом Excel в `apps/backend/src/prisma/import-excel.ts`. Обращение из зарегистрированных HTTP-обработчиков не найдено |
| `minio → decode-uri-component, fast-xml-builder, lodash` | 3 | Пакет остаётся в backend dependencies. Обращение приложения к MinIO не найдено |
| `tailwindcss-animate → tailwindcss → postcss → nanoid, source-map-js` | 6 | Цепочка сборки CSS. Функции этих пакетов не вызываются зарегистрированными HTTP-обработчиками |

Числа относятся к записям advisory. Вывод о достижимости основан на путях lockfile, анализе импортов и зарегистрированных маршрутов. Открытые импортер и сборка требуют отдельных обновлений. Предупреждение Vite о размере основного чанка остаётся, размер JS после миграции около 927 КБ.
