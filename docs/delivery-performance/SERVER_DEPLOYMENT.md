# Общий тестовый сервер

На сервере нужен Docker Engine с Compose и место для двух образов, PostgreSQL, вложений и резервных копий. Скачайте тот же артефакт. На Windows запустите `install.ps1 -Action Setup -BindAddress <адрес-интерфейса>` в PowerShell. Команда с явным адресом рассчитана на согласованный внутренний интерфейс. Для Linux оператор может использовать тот же PowerShell 7 или выполнить эквивалентные команды Compose с переменными из `compose.yml`.

Сначала оставьте HTTP на loopback. Для сотрудников из разных сетей согласуйте управляемый VPN, контроль доступа и HTTPS на внутреннем обратном прокси. PostgreSQL доступна по сети Compose. В общий адрес подставьте имя, выданное оператором, и дайте каждому сотруднику отдельную учётную запись. Это процедура подготовки сервера; внешний адрес, DNS, VPN и сертификаты здесь не развёртываются.

Для восстановления сначала создайте **другой** `jv-tester-…` проект с отдельными томами, тем же приложением и совместимой PostgreSQL. Восстановите `database.dump` через `pg_restore --exit-on-error` в пустую базу этого проекта и скопируйте вложения в её том `uploads`. Проверьте readiness, авторизацию, образцы заказов и документов и открытие вложений до переключения пользователей. При ошибке обновления оставляйте оба комплекта данных сохранёнными до окончания проверки.

## Изолированный общий стенд с HTTPS

Разверните опубликованный пакет в новой папке состояния и оставьте приложение на `127.0.0.1`. Для общего доступа используйте отдельный TLS-прокси на согласованном частном IPv4 интерфейсе. В следующем примере `$Package`, `$State` и `$PrivateAddress` заранее указывают на пакет, новую папку состояния и доступный серверу частный IPv4. Для ранее опубликованного архива без шаблона возьмите [Caddyfile из репозитория](../../deploy/tester/Caddyfile.acceptance).

```powershell
powershell.exe -NoProfile -File (Join-Path $Package 'install.ps1') -Action Setup -StateDirectory $State -Port 3346
if ($LASTEXITCODE) { throw 'Tester setup failed' }
$settings = ConvertFrom-StringData (Get-Content -LiteralPath (Join-Path $State 'tester.env') -Raw)
if ($settings.PROJECT -cnotmatch '^jv-tester-[0-9a-f]{16}$') { throw 'Unexpected Docker project' }
$proxy = $settings.PROJECT + '-https'
$network = $settings.PROJECT + '_default'
$caddyfile = (Resolve-Path -LiteralPath (Join-Path $Package 'Caddyfile.acceptance')).Path
$image = 'caddy@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0'
docker pull $image
docker run -d --name $proxy --network $network --restart unless-stopped `
  --label 'com.jvjoy.environment=isolated-tester-acceptance' `
  --publish "${PrivateAddress}:3446:443" `
  --env "JV_TESTER_TLS_HOST=$PrivateAddress" --env "JV_TESTER_PROJECT_MARKER=$($settings.PROJECT)" `
  --mount "type=bind,source=$caddyfile,target=/etc/caddy/Caddyfile,readonly" `
  --mount "type=volume,source=$proxy-certs,target=/data" $image
```

Дождитесь сообщения о выдаче сертификата в логах выделенного прокси. Экспортируйте только публичный `root.crt` из `/data/caddy/pki/authorities/local/root.crt`, сверяйте его SHA‑256 по отдельному доверенному каналу и передайте оператору клиентских машин. Корневой приватный ключ остаётся в томе Caddy. Браузеру нужен корректно доверенный HTTPS для защищённого контекста и `crypto.randomUUID`. Приёмочный Chrome использует только ключ сертификата, предварительно проверенный с этим CA, в отдельном процессе. [Caddy и внутренние сертификаты](https://caddyserver.com/docs/running)

Внешний доступ зависит от маршрута клиента и входящих правил Windows. Проверка на том же хосте и из отдельной Docker-сети подтверждает работающий HTTPS-прокси. Вход с другого физического компьютера проверяется отдельно. [Результаты общей приёмки](SHARED_STAND_ACCEPTANCE.md)
