# Развёртывание

Для проверки кода используйте [локальный запуск](../README.md#быстрый-старт-для-проверки). Ниже описана схема отдельного Linux-сервера с Node.js 24, постоянным каталогом для SQLite и Caddy как обратным HTTPS-прокси. В проекте нет готовой облачной конфигурации и автоматического развёртывания. Рабочий режим выключает вход демонстрационных аккаунтов. Готовых CLI для управления рабочими аккаунтами и регистрации через интерфейс нет.

## Сборка и запуск

1. Подготовьте DNS-имя, сертификат или автоматическую выдачу сертификата на прокси, отдельную сервисную учётную запись и закрытое хранилище. В примерах `projects.example.org` — условный домен, `spbieiu` — заранее созданная системная учётная запись.
2. Клонируйте репозиторий и выберите проверенную версию.

   ~~~sh
   git clone <HTTPS-адрес-репозитория> /opt/spbieiu-tech
   cd /opt/spbieiu-tech
   npm ci
   npm run check
   ~~~

3. Создайте закрытый каталог данных и настройте среду.

   ~~~sh
   sudo install -d -m 0700 -o spbieiu -g spbieiu /var/lib/spbieiu-tech
   sudo install -d -m 0750 -o root -g spbieiu /etc/spbieiu-tech
   sudoedit /etc/spbieiu-tech/app.env
   sudo chown root:spbieiu /etc/spbieiu-tech/app.env
   sudo chmod 0640 /etc/spbieiu-tech/app.env
   ~~~

   ~~~dotenv
   NODE_ENV=production
   HOST=127.0.0.1
   PORT=3000
   APP_ORIGINS=https://projects.example.org
   TRUST_LOOPBACK_PROXY=1
   DATA_DIR=/var/lib/spbieiu-tech
   ~~~

4. Добавьте на том же сервере правило Caddy. Откройте во внешнем firewall порты 80/443 для прокси. Express размещается на loopback. Установите ограничение тела запроса прокси с учётом `MAX_FILE_MB` и накладных расходов multipart. Весь трафик приложения направляйте на Express.

   ~~~caddyfile
   projects.example.org {
       reverse_proxy 127.0.0.1:3000
   }
   ~~~

5. Проверьте путь к Node.js для сервисной учётной записи. Пример модуля systemd в `/etc/systemd/system/spbieiu-tech.service`. При необходимости замените `/usr/bin/node` фактическим абсолютным путём к Node.js 24.

   ~~~ini
   [Unit]
   Description=СПбИЭиУ Tech API
   After=network.target

   [Service]
   User=spbieiu
   Group=spbieiu
   WorkingDirectory=/opt/spbieiu-tech
   ExecStart=/usr/bin/node --env-file=/etc/spbieiu-tech/app.env server/index.mjs
   Restart=on-failure
   UMask=0077
   NoNewPrivileges=true

   [Install]
   WantedBy=multi-user.target
   ~~~

   ~~~sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now spbieiu-tech
   sudo systemctl status spbieiu-tech
   curl -fsS https://projects.example.org/api/health
   curl -fsSI https://projects.example.org/
   ~~~

6. Проверьте доступность страницы, сертификат, HSTS и заголовки на реальном домене. Проверьте с тестовыми рабочими аккаунтами HTTPS, вход, права и флаг `Secure`. Рабочие учётные записи и назначения студента преподавателю должен подготовить администратор по согласованному процессу. При сбое смотрите `sudo journalctl -u spbieiu-tech -n 50`. В production прямой HTTP-запрос к Express отклоняется.

## Резервное копирование

Ключ создаётся средствами вашей инфраструктуры. Приложение принимает в `BACKUP_KEY_FILE` путь к файлу с ровно 32 случайными байтами. На Unix ключ должен быть закрыт от группы и остальных. Храните ключ отдельно от каталога копий. Настройте `BACKUP_DIR` и, при необходимости, `BACKUP_RETENTION_DAYS` в файле среды. После настройки выполните от имени сервисной записи:

~~~sh
node --env-file=/etc/spbieiu-tech/app.env scripts/backup.mjs create
node --env-file=/etc/spbieiu-tech/app.env scripts/backup.mjs restore \
  /var/backups/spbieiu-tech/<имя-копии>.spbieiu-backup /var/lib/spbieiu-restore-test
~~~

Каталог восстановления должен отсутствовать до запуска, а его родитель — разрешать запись сервисной записи. Подставьте имя конкретной копии. Скрипт проверяет SQLite и целостность вложений. Снимок шифруется AES-256-GCM, сессии и счётчики входа из него исключаются. По умолчанию хранятся копии за семь суток. Перенос на рабочий каталог выполняйте только после проверки изолированного восстановления, остановки процесса и сохранения действующей базы.

## Обновление и откат

1. Создайте резервную копию и проверьте её восстановление.
2. Возьмите проверенный коммит или тег в отдельный каталог. Выполните `npm ci` и `npm run check`, затем проверьте старт на копии данных.
3. Остановите сервис, переключите каталог кода в unit и запустите сервис. Рабочий `DATA_DIR` храните отдельно. Проверьте `/api/health`, вход и целостность вложений.
4. Если новая версия не подходит, сначала верните прежний код и проверьте совместимость схемы. При несовместимой миграции восстановите подтверждённую копию в отдельный каталог. Учитывайте изменения, сделанные после снимка.

Список ограничений и проверок для публичной эксплуатации приведён в [SECURITY.md](../SECURITY.md).
