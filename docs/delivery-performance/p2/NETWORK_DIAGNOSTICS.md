# Диагностика сети Windows

[Диагностический скрипт](../../../deploy/tester/network-diagnostics.ps1) включён в архив. На сервере вызовите его с адресом origin, папкой состояния и публичным CA. На клиентской Windows используйте те же адрес и CA с переключателем -ClientOnly. Запуск на клиенте не требует Docker. Скрипт проверяет DNS, маршрут, TCP, HTTPS с валидацией цепочки и SAN, readiness и 401 без входа. Серверный режим добавляет фактические bind-адреса, health, Windows Firewall и опциональную пробу из Docker.

    .\network-diagnostics.ps1 -Server $Origin -StateDirectory $State -CaCertificate $Ca
    .\network-diagnostics.ps1 -Server $Origin -CaCertificate $Ca -ClientOnly

## Что установлено

- HTTP приложения опубликован только на loopback. Caddy слушает выделенный частный IPv4 Ethernet. PostgreSQL доступна только внутри Docker.
- Chrome и curl на хосте получили рабочий HTTPS. Workspace вернул 200, API без авторизации — 401. В Chrome подтверждены защищённый контекст и crypto.randomUUID. Проба до прокси из отдельной Docker-сети сохранила исходную проверку SAN и вернула 200.
- Путь из стандартной bridge-сети до опубликованного Ethernet-порта завершился тайм-аутом. В настройках Docker найдена виртуальная сеть 192.168.0.0/20, адрес хоста попадает также в локальную Ethernet-сеть 192.168.1.0/24. Это возможная причина выбора маршрута внутри Docker, а не установленная причина сбоя второго ПК. Docker также исчерпал стандартный пул при создании следующей сети. Для тестовых проектов использована свободная явная подсеть.
- Отчёт ActiveStore показал отключённые профили Windows Firewall. У текущей сессии нет доступа к чтению детальных портовых правил. Настройки хоста не менялись. Вклад Windows Firewall, Wi-Fi-изоляции, VPN и сетевых ACL на целевом компьютере остаётся неопределённым.
- Приложение использует API того же origin и заголовок Authorization. Cross-origin CORS нужен dev-сборке. Cookie для сессии JV и WebSocket для этого сценария не требуются. Никаких изменений серверной авторизации P2 не вводит.

Проба с -ClientNetwork использует адрес из обычного контейнерного маршрута. Для отдельно подключённой к прокси сети -ClientProxyAddress задаёт транспортный адрес и сохраняет проверку исходного SAN. К отчёту с Windows добавляйте результат с целевого компьютера, тип подключения и время проверки. [Публикация портов Docker](https://docs.docker.com/engine/network/port-publishing/) · [Правила Windows Firewall](https://learn.microsoft.com/en-us/powershell/module/netsecurity/get-netfirewallrule)
