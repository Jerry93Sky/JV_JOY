# Общий тестовый сервер P2

На Windows-операторе установите проверенный Docker-пакет. На компьютере сотрудника нужен браузер. Используйте один URL, выданный оператором. В режиме LAN это один внутренний IPv4 Ethernet или согласованное внутреннее DNS-имя. В режиме VPN укажите частный IPv4 управляемого VPN-интерфейса и тот же внутренний DNS для VPN-клиентов. VPN и DNS настраивает оператор организации. Маршрут VPN не проверен на целевом клиенте.

    .\install.ps1 -Action Setup -StateDirectory $State -Port 3356
    .\start-shared.ps1 -Mode LAN -InterfaceAlias $Interface -BindAddress $PrivateIp -StateDirectory $State -HttpsPort 3456 -PublicCaPath $Ca
    .\network-diagnostics.ps1 -Server $Origin -StateDirectory $State -CaCertificate $Ca

Если стандартный пул Docker исчерпан или пересекается с физической сетью, оператор подбирает свободную частную подсеть для нового проекта и добавляет -NetworkSubnet. Перед выбором проверяются маршруты хоста и Docker IPAM. Значение привязано к папке состояния. Для VPN замените -Mode LAN на -Mode VPN и укажите выделенный VPN-интерфейс. Приложение слушает на loopback. Процедура проверяет отсутствие внешнего порта PostgreSQL.

Передайте только публичный CA из -PublicCaPath. Сверьте SHA‑256 по отдельному доверенному каналу, затем доверенный администратор устанавливает сертификат в корневое хранилище клиента. Файл приватного ключа остаётся в томе Caddy. Пакет сохраняет проверку TLS и совпадение имени. [Локальный CA Caddy](https://caddyserver.com/docs/running)

Если у согласованного интерфейса включён Firewall, администратор после анализа ActiveStore добавляет точное правило для согласованного CIDR клиентов. Пример для профиля Private, параметры берутся из реальной схемы.

    New-NetFirewallRule -DisplayName 'JV tester HTTPS' -Direction Inbound -Action Allow -Protocol TCP -InterfaceAlias $Interface -LocalAddress $PrivateIp -LocalPort 3456 -RemoteAddress $ApprovedClientCidr -Profile Private
    certutil.exe -user -addstore Root $Ca

Проверку с физического устройства проводят после согласования ACL и маршрута. Пользователю выдают индивидуальный аккаунт с подходящей ролью. Пароли передают отдельно от ссылки. Readiness и статус контейнеров доступны в диагностике. Приложение логирует результат маршрута и код ошибки. Тела запросов и токены не входят в диагностические замеры. [Приёмка сети](REMOTE_CLIENT_ACCEPTANCE.md) · [Резервная копия и обновление](UPGRADE_REHEARSAL.md)
