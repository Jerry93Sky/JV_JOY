# R7.1 · краткая инструкция оператору

## Изолированный Windows стенд

В новой рабочей копии ветки R7.1, при запущенном Docker Desktop в режиме Linux:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/r7/lab.ps1 -Action Init
docker --context desktop-linux ps --filter name=jv-r71-source
# После healthy
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/r7/lab.ps1 -Action Migrate
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/r7/lab.ps1 -Action Start
```

Откройте `http://127.0.0.1:3371/jv/orders/new`. Логин `admin`, начальный пароль в `r71.env.local`, поле `ADMIN_INITIAL_PASSWORD`. Храните локальный файл в закрытой папке. Остановка сервера — Ctrl+C в терминале запуска. Для отдельной тестовой БД используйте `docker --context desktop-linux stop jv-r71-source`. Повторный запуск — `docker --context desktop-linux start jv-r71-source`, после healthy снова `Start`.

## Backup, обновление и диагностика

- Следуйте [инструкции backup/restore](R7_1_BACKUP_RESTORE.md). Для обновления сначала проверьте восстановление, сохраните вложения, затем запустите миграции в изолированной копии. Для установленной пользовательской P6 нужна отдельно согласованная процедура.
- `/health/live` показывает доступность процесса. `/health/ready` проверяет PostgreSQL с ограничением времени. При 503 проверьте локальный контейнер и свободное место, затем повторите действие с тем же черновиком или ключом записи.
- Сохраните время, HTTP-код, путь без query, значение `X-Request-Id` и состояние контейнера. Используйте `docker ps` и адрес health. Конфигурацию, JWT, данные клиентов и архивы БД в диагностические сообщения не включайте.
- При 409 редактор сохраняет локальный ввод. Сравните с серверной версией и выберите восстановление или отдельный заказ. Trace после рестарта следует получить новым расчётом.
