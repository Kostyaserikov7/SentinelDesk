# SentinelDesk — исправление MFA rate limiting и проверка Node.js

**Дата:** 17 декабря 2026 г.

**Ветка:** `fix/mfa-rate-limit-hardening`

**Коммит исправления:** `5371de0d127a17d86c0ec388f290f4a1df4468d5`

**Основной стенд:** https://sentineldesk-demo-2026.duckdns.org

**Проверочный стенд:** https://check.sentineldesk-demo-2026.duckdns.org (не изменялся)

## 1. Исходные версии

| Что | Значение |
|---|---|
| Commit, проверенный Security Review | `ff1dd26ffb4e8cbe33bcaaa452ceb814b5f6f127` |
| Фактический локальный HEAD до работы | `ff1dd26ffb4e8cbe33bcaaa452ceb814b5f6f127`, ветка `main`, рабочее дерево чистое |
| Фактический код на основном VPS до работы | `ff1dd26ffb4e8cbe33bcaaa452ceb814b5f6f127` |
| Активный backend-образ до работы | `sentineldesk-local:auth10-api`, image ID `sha256:8a131e8f5348edc3d1f60032f95fae140ae9f9f8ccdbc26dd2fa136373df2689` |
| Активный check backend-образ | `sentineldesk-local:auth10-api`, тот же image ID |

Версия VPS установлена не по тегу: исходники в бэкапе сверены с blob-ами `ff1dd26` (18 из 20 файлов `backend/src` совпали побайтово; ещё 2 отличались только завершающим CR — известная особенность предыдущего развёртывания), а активный образ совпал с образом Release 010. После работы основной VPS работает на образе, собранном из коммита исправления; check-стенд остался на прежнем образе.

## 2. Идентификация VPS, DNS и SSH

- **DNS:** на 2026-12-17 19:13 UTC оба домена (`sentineldesk-demo-2026.duckdns.org` и `check.sentineldesk-demo-2026.duckdns.org`) разрешаются в **132.243.213.44** (A, DuckDNS). Совпадает с известным IPv4.
- **SSH:** отдельного `~/.ssh/config` нет. Использована уже настроенная схема развёртывания: `%LOCALAPPDATA%\SentinelDesk\VPS-2026\vps_host` как `UserKnownHostsFile`, `StrictHostKeyChecking=yes`, `IdentitiesOnly=yes`, существующий ключ; для системных работ — `root@132.243.213.44`. `StrictHostKeyChecking=no` не использовался.
- **Фактический живой SSH host key:** `ssh-ed25519` **SHA256:68OrY3nQA/BFHVNoWS19Us9PG6sTb+KWJXWkYapGgFo**. Он же записан в доверенном `vps_host` и подтверждён строгим handshake.
- В общем `%USERPROFILE%\.ssh\known_hosts` для этого IP хранится **прежний** ключ `ssh-ed25519 SHA256:/qVRhFbYJkcfgT2RTxtSfywKAjBDGNi9ASoS1Kt52Jo` (а также старые RSA/ECDSA). Строгая проверка по общему файлу ожидаемо завершилась `REMOTE HOST IDENTIFICATION HAS CHANGED`; никакого автоматического принятия нового ключа и изменения `known_hosts` не было. Это известное, задокументированное состояние: в материалах прошлого развёртывания от 12.12.2026 указано, что общий `known_hosts` содержит прежний ключ, а владелец подтвердил новый fingerprint `68Or…` через консоль провайдера; для подключения используется отдельный `vps_host` с `StrictHostKeyChecking=yes`. Живой ключ совпал с ранее подтверждённым ключом развёртывания.
- Сервер: hostname **VM-770948**, **Ubuntu 24.04.5 LTS**, ядро 6.8.0-155-generic, **1 vCPU**, **1967 MiB RAM** (~683–810 MiB доступно в момент проверок), диск 58G (на момент бэкапа: 16G занято, 42G свободно, 27%). Docker **29.1.3** (build 29.1.3-0ubuntu3~24.04.2), Docker Compose **2.40.3+ds1-0ubuntu1~24.04.1**, storage driver overlayfs, cgroup v2.

## 3. Резервная копия до изменений

**Путь на VPS:** `/var/backups/sentineldesk/pre-mfa-security-fix/20261217-184352/`

**Время:** 2026-12-17T18:43:52Z

**Размер:** 395 MiB, 30 файлов. `umask 077`; дерево `pre-mfa-security-fix` и каталог — `700 root:root`; файлы — `600 root:root`. Каталог находится вне webroot и не входит в Git.

Включено:

- `/srv/sentineldesk` (backend, frontend, ops, compose-файлы, package.json/package-lock, существовавшие релизные артефакты; большие старые `images.tar.gz` исключены из tar и заменены сохранёнными образами);
- `/etc/sentineldesk` целиком (runtime env, TLS/mTLS и ключи);
- `/usr/local/sbin/desk`, `/usr/local/sbin/desk-backup`;
- main-ветки Certbot: renewal config, live/archive certificate и deploy-hook;
- Docker Compose-файлы, `compose-resolved.yaml` (файл с раскрытыми env-секретами, только внутри защищённого бэкапа), inspect контейнеров и образов main-проекта;
- `auth10-images.tar.gz` и `auth10-source.tar` — существовавшие образы и снимок исходников текущего auth10;
- Nginx: `/srv/sentineldesk/ops/production.conf`, копия из работающего контейнера (`/etc/nginx/sentinel.conf`), результат `nginx -T -c /etc/nginx/sentinel.conf`; SHA-256 обеих копий конфигурации совпал (`16cbcbbb757a523a6890ee74488b3b9fa0651868383a6f291fe72c7ca5f13d7b`);
- сведения о сервере, Docker, образах и их digest.

**PostgreSQL.** Согласованный дамп `pg_dump -Fc` (PostgreSQL 16.16) из работающего main-контейнера: `database.dump`, 110057 байт, SHA-256 `3985bc6fecfa4a7ed4e5d99bc77ec4cc434fba09cf44aaa360ef7a65da87772c`. Роли и глобальные определения — `globals.sql` (6 `CREATE ROLE`). Дамп проверен на VPS: `pg_restore --list` — 159 строк TOC, 16 записей `TABLE DATA`, полный поток прочитан `pg_restore -f /dev/null` (exit 0). Миграции: 10 применённых записей `_prisma_migrations`, 11 файлов миграций (10 SQL + `migration_lock.toml`) с SHA-256.

**Контрольные суммы.** `SHA256SUMS` на 28 файлов; `sha256sum -c SHA256SUMS` — все OK, exit 0; результат в `checksum-verification.txt`. Контрольная сумма `application-and-config.tar.gz` — `305410a6fef7079f9a9dd21ffc0f8460d234e7ad23ad23e16a6bca7f3315755d`.

### Скачанный ZIP

- Фактический Desktop, полученный через Known Folder API: **`C:\Users\kosty\OneDrive\Desktop`** (Desktop перенаправлен в OneDrive).
- Файл: **`C:\Users\kosty\OneDrive\Desktop\SentinelDesk-backup-20261217-184352.zip`**, 413194517 байт.
- Шифрование: **AES-256** (WinZip AE-2, strength=3; `-mem=AES256`). Все 30 файловых записей помечены как зашифрованные. 31 запись = 30 файлов + корневой каталог.
- SHA-256 на VPS: `c9e8fcd6290127267ec5e106180a89451e58d8d3f656d1df10e8bb938036fb7d`.
- SHA-256 локально: `c9e8fcd6290127267ec5e106180a89451e58d8d3f656d1df10e8bb938036fb7d`.
- **Сравнение: совпадает.** Рядом сохранён `SentinelDesk-backup-20261217-184352.zip.sha256`.
- Целостность: `7z t` — `Everything is Ok`; `pyzipper` `testzip()` — `None`; список файлов проверен. Извлечённый из ZIP `database.dump` имеет SHA-256 `3985bc…` (совпадает с VPS), а `pg_restore --list` по нему выполнен локально (PostgreSQL 16 container): exit 0, 159 строк, SHA-256 списка совпал с архивным `database.list`. Повторный полный `pg_restore -f /dev/null` — exit 0.
- Пароль сгенерирован CSPRNG в памяти, не записан в отчёт, скрипты, логи, Git или историю команд. Для владельца Windows-профиля он сохранён только в DPAPI-защищённом файле `SentinelDesk-backup-20261217-184352.zip.password.dpapi` на Desktop; рядом лежат helper-скрипты `Read-SentinelDeskBackupPassword.ps1` и `.cmd` (без пароля). Бэкап на VPS не удалялся.

## 4. Исправление 1 — конкурентный MFA rate-limit

**Причина.** `limits.auth` для `factor` в `before` только читал `RateBucket` и сравнивал `hits >= limit`, а `after` увеличивал счётчик лишь после `INVALID_AUTH`. Параллельные запросы успевали все прочитать старое значение; при откате транзакции проверки кода попытка тоже не учитывалась, а challenge восстанавливался.

**Исправление.** В `backend/src/limits.ts` общая `auth()` теперь **до** проверки пароля/TOTP атомарно резервирует попытку: `increment(keys, failureWindow)` выполняет один PostgreSQL `INSERT … ON CONFLICT DO UPDATE` (с `statement_timestamp()` окна 5 минут) и возвращает итоговые `hits`; блокировка — при `hits >` действующего порога (`12` для subject, `24` для source). Учёт больше не делается в `after`: удалён `record`, откат транзакции проверки кода не может вернуть счётчик. Запрос, получивший `hits > 12`, до фактической проверки TOTP получает `429 RATE_LIMIT` и `Retry-After`. Успешный код тоже расходует зарезервированную попытку; защита от повторного TOTP/recovery-кода (`advance_totp`, удаление использованного recovery-кода в транзакции) не менялась. Окно 5 минут и пороги 12/24 сохранены; миграция не нужна. Та же атомарная схема применяется к `factor` и `registration`; для `password` она уже была такой.

Порог/бэкофф/аудит-сигнал сохранены: `authThresholdReached` выставляет `authThreshold` только на `INVALID_AUTH` при достижении порога.

## 5. Исправление 2 — MFA-бюджет только после подтверждённого пароля

**Причина.** `/api/v2/login/password` при любом пароле создавал challenge с `rateSubject = limits.account(email)`. Неверный пароль с чужим email давал атакующему доступ к тому же `factor-subject`, что использует настоящий пользователь после входа/reauth.

**Исправление (`backend/src/auth.ts`).**

- `accepted = correct && account?.active ? account : undefined`.
- В challenge записывается `rateSubject: accepted ? limits.account(accepted.email) : undefined`. Для неверного пароля, неизвестного или неактивного аккаунта account-subject не выбирается.
- `factorLimit` при наличии challenge использует только `challenge.rateSubject` (не откатывается на `res.locals.user`); для аутентифицированных `/security/reauth` и операций со вторым фактором account-subject по-прежнему берётся из подтверждённой сессии.
- Неверный пароль и связанные с ним анонимные challenge расходуют `password-*` (существующий антибрутфорс пароля) и `factor-source` (24/5 мин на проверенный IP), но не `factor-subject` реального аккаунта. Source-ключ общий для всех сессий с одного IP и хранится в PostgreSQL, поэтому создание множества анонимных challenge не создаёт новый бюджет. Внешние ответы и тексты ошибок не менялись.
- Account-based защита после успешного пароля сохранена: `factor-subject` (12/5 мин) защищает TOTP/recovery от перебора в login, reauth, смене пароля, замене/восстановлении фактора.

**IP и reverse proxy.** `trust proxy` не изменялся: доверяется только непосредственный peer с адресом `config.APP_PROXY_IP` и только при `hop === 0`; в production `APP_PROXY_IP=172.30.54.10` совпадает с IP nginx в сети `sentineldesk-vps_edge` (backend — `172.30.54.11`). `server.ts` дополнительно требует mTLS-сертификат CN `sentineldesk-proxy`, peer-адрес прокси, один валидный `X-Forwarded-For`, `X-Forwarded-Proto: https`, корректный Host. Nginx в `ops/production.conf` перезаписывает `X-Forwarded-For $remote_addr`, задаёт `X-Forwarded-Proto https`, очищает `Forwarded`, не использует `X-Real-IP`; backend к произвольным client-заголовкам не обращается. Nginx не изменялся. Локальный тест C с намеренно неверным `APP_PROXY_IP` подтвердил, что XFF не становится источником: 48 запросов с разными XFF учтены как один source и 49-й получил 429, bucket-ов подставных адресов нет.

## 6. Node.js и CVE-2026-111497

Официальные источники (проверены 17.12.2026): [бюллетень Node.js от 21.10.2026](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases), [выпуск v22.23.4](https://nodejs.org/en/blog/release/v22.23.4), [OSV CVE-2026-111497](https://api.osv.dev/v1/vulns/CVE-2026-111497). Уязвимость — out-of-bounds write в Brotli-декодере при `node:zlib`; исправлено в **22.23.4, 24.22.1, 26.12.1** (соответствующие ветки ниже уязвимы).

Фактическое состояние до изменений:

- backend в работающем main-контейнере: **Node.js v22.24.0** (`desk exec -T backend node --version`);
- `Dockerfile`: `FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070`; новая сборка из этого digest и текущего Dockerfile даёт v22.24.0 — **исправленный runtime**;
- локальный native Node: **v22.13.1** (уязвим, использовался только для тестов/сборки);
- `express.json({ limit: "20kb" })` с распаковкой по умолчанию; Nginx `client_max_body_size 24k`; фронтенд отправляет обычный JSON (`Content-Type: application/json`, `JSON.stringify`, без Content-Encoding).

**Действия.** Поскольку production-контейнер уже использует исправленную версию, Dockerfile, базовый image digest, runtime и зависимости не менялись. Дополнительно: `package.json`/`package-lock.json` `engines.node` подняты с `>=22.12` до `>=22.23.4`; в `backend/src/server.ts` добавлен отказ запускаться на неисправленных версиях (22.23.4 / 24.22.1 / 26.12.1 и новее соответствующей ветки). Локальный Node v22.13.1 теперь завершает запуск с явной ошибкой CVE-2026-111497.

Поскольку Brotli входящим JSON-телом приложению не нужен, перед `express.json` добавлен middleware, отклоняющий `Content-Encoding`, содержащий `br`, с `415 UNSUPPORTED_ENCODING` до вызова Brotli-декодера. Gzip/deflate и обычный JSON не отключены, лимиты тела 20kb/24k не менялись. Это defence-in-depth; опасные PoC и большие тела на публичный сервер не отправлялись.

## 7. Изменённые файлы

| Файл | Что изменено |
|---|---|
| `backend/src/limits.ts` | атомарный резерв попытки до проверки; удалён after-record; сохранены пороги/окно/бэкофф |
| `backend/src/auth.ts` | `rateSubject` только для подтверждённого активного аккаунта; principal не подставляет account при наличии challenge |
| `backend/src/app.ts` | отклонение входящего `Content-Encoding: br` до `express.json` |
| `backend/src/server.ts` | проверка версии Node.js на исправление CVE-2026-111497 |
| `package.json`, `package-lock.json` | `engines.node >=22.23.4` |
| `tests/api.test.ts` | 5 регрессионных тестов A/B/C/Brotli; существующие тесты не ослаблены |
| `docs/security/MFA_RATE_LIMIT_HARDENING_REPORT.md` | этот отчёт |

Новых миграций, изменений frontend/HTML/CSS/текстов, OpenAPI-маршрутов, модели ролей, регистрации, каталога, заявок и административной панели нет. На VPS вне Git изменён только `/srv/sentineldesk/compose.public.yaml` (4 ссылки на images `auth10-*` → `mfa-5371de0-*`) и синхронизированы изменённые backend-исходники; копия compose до изменения — в `/srv/sentineldesk-releases/5371de0…/compose.public.before-mfa.yaml`.

## 8. Тесты и проверки

| Проверка | Результат |
|---|---|
| `npm run build` (Prisma Client + `tsc`, strict) | exit 0 после финальных изменений |
| `prisma validate` | схема валидна |
| `prisma migrate status` (QA `sentineldesk_test`) | 10 migrations found; database schema is up to date |
| `node ops/check-config.mjs` | pass (compose topology, limits, Nginx forwarding) |
| `node --check frontend/assets/*.js` | 0 ошибок (12 JS; frontend — статические файлы без отдельного build-шага) |
| `git diff --check` | exit 0 |
| Vitest до изменений (baseline) | 5 files, **57/57** passed |
| Vitest после изменений (`npm test`) | 5 files, **62/62** passed, 48.74 s |
| Playwright на QA-стеке с образом финального коммита | **5/5** passed (`desk-auth-qa`, HTTPS `:11443`) |
| Gitleaks 8.30.1, рабочий срез | no leaks found |
| Gitleaks 8.30.1, история Git | no leaks found |
| `pg_restore --list` / полное чтение дампа | exit 0 (VPS и локально) |

**Новые регрессионные тесты (`tests/api.test.ts`):**

- **A.** 40 параллельных заведомо неверных TOTP после корректного пароля: ровно **12** ответов `401 INVALID_AUTH` (фактическая проверка), **28** — `429 RATE_LIMIT`; `RateBucket` source и subject имеют hits=40 (ровно по одному резерву на запрос); затем корректный TOTP пока получает 429; после перевода `resetAt` в прошлое (окно истекло) — `200`. Это проверяет атомарность, отсутствие обхода и восстановление окна.
- **B.** ADMIN-fixture; 4 независимые сессии с одного attacker IP, 4 неверных пароля и 24 неверных TOTP на фиктивных challenge: все 24 — `401`; `factor-subject` администратора остаётся 0. Настоящий ADMIN с другого IP входит по паролю + TOTP (`200`) и проходит reauth recovery-кодом (`200`); его factor-subject = 2. 25-й запрос атакующего с того же IP — `429` (source-лимит работает).
- **C.** Два независимых источника с неверным паролем: source A расходует 24 попытки (все 401), 25-я — 429; source B всё ещё получает 401; `factor-subject` цели равен 0; владелец входит с корректным TOTP. Отдельный тест с неверным `APP_PROXY_IP` подтверждает, что подмена `X-Forwarded-For` не создаёт новые source-бакеты.
- **Brotli.** `Content-Encoding: br` с безопасным небольшим JSON → `415 UNSUPPORTED_ENCODING` без распаковки; gzip-JSON по-прежнему доходит до обработчика (200 для неверного входа), обычный JSON работает во всём наборе.
- **D (регрессия MFA)** покрыта существующими тестами, которые все прошли: обычный вход и ошибки пароля/TOTP, корректные TOTP/recovery, однократность TOTP и recovery при параллельных запросах, reauth и ротация CSRF, истечение recent (5 мин), отзыв сессий, замена/восстановление фактора.

## 9. Деплой на основной VPS

Перед деплоем повторно проверены DNS (оба домена → 132.243.213.44), SSH host key (68Or…, strict, `vps_host`), основной Compose-проект, текущий commit, миграции (10/10) и ресурсы (на момент деплоя 41G свободно; RAM ~694 MiB available). Check-проект не затрагивался.

- Локально собраны из коммита `5371de0…` образы: `sentineldesk-local:mfa-5371de0-api` — `sha256:e2f8e647db21e84233cc7e6c0cfac55e0ffcd04f9e856c646ca1616d66b224c0`; `sentineldesk-local:mfa-5371de0-migrate` — `sha256:1908f5b9b7dff9d1809146e76a3edcfd9143c09b41b200c94df400607131b9c9`.
- Архивы `mfa-5371de0-source.tar` (SHA-256 `94bf7991…`) и `mfa-5371de0-images.tar.gz` (SHA-256 `fbf06231…`) загружены в `/srv/sentineldesk-releases/5371de0d127a17d86c0ec388f290f4a1df4468d5/` (700 root) и сверены по SHA-256. `docker load` загрузил оба образа; image ID совпали с локальными.
- В `compose.public.yaml` заменены только image-теги (4 места) на `mfa-5371de0-*`; `desk config --quiet` прошёл. Хост-исходники `backend/src` и package-файлы синхронизированы с `git archive` коммита; `diff` дерева исходников с коммитом пуст.
- Выполнено `desk up -d --no-build --no-deps --wait --wait-timeout 180 backend`: пересоздан **только** backend-контейнер; db/nginx/migrate/provision не перезапускались. Backend healthy, `RestartCount=0`. Никаких `docker compose down`, prune, удаления volumes, `migrate reset` не выполнялось.
- Фактически работающий backend: `sentineldesk-vps-backend-1`, `Config.Image=sentineldesk-local:mfa-5371de0-api`, container image `sha256:e2f8…`, **Node.js v22.24.0**. Все 20 JS-модулей `dist/backend/src/*.js` в контейнере совпали по SHA-256 с локальной сборкой коммита. `desk exec -T backend node ops/health.mjs` — exit 0; `SELECT 1` — 1; `_prisma_migrations`: 10 finished/10; миграции не добавлялись.
- **Фактический commit на основном VPS:** `5371de0d127a17d86c0ec388f290f4a1df4468d5` (по исходникам и хешам dist-образa; исходники VPS совпали с `git archive` этого коммита). Check-стенд остался на `sentineldesk-local:auth10-api` `8a131e…` и работает.

## 10. Проверка после деплоя (только безопасные чтения)

- backend health — exit 0, контейнер healthy; PostgreSQL connection — `1`; migrations — 10/10.
- `GET https://sentineldesk-demo-2026.duckdns.org/login` → 200; `/api/session` → 200; `/api/public/services` → 200. TLS: TLSv1.3, TLS_AES_256_GCM_SHA384, сертификат Let's Encrypt ECDSA (CN sentineldesk-demo-2026.duckdns.org, valid 2026-12-12 → 2027-03-12), `authorized:true`; HTTP → HTTPS 308.
- Security headers на `/login`: `Content-Security-Policy` (`default-src 'none'…`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` (camera/microphone/geolocation), `Strict-Transport-Security: max-age=31536000`, `Cache-Control: no-store`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY`.
- **Интерфейс не изменялся:** `/login` и все 12 `/assets/*` до и после деплоя совпали по SHA-256 (13/13), в коммите нет изменений `frontend/`.
- **Check-стенд не изменялся:** до и после совпали все 13 frontend-файлов (включая `index.html`), `/login` и `/assets/*` по SHA-256; `sentineldesk-check-backend-1` остался с image `sha256:8a131e…`, тем же `StartedAt` (2026-12-12T17:04:59Z) и PID 200440; SHA-256 его frontend, compose-файлов, env-файла и `/srv/sentinel-check/compose.public.yaml` не изменились. `/api/session` на обоих сайтах по-прежнему 200; его тело отличается от baseline только новым случайным CSRF-токеном.
- Изменённый `compose.public.yaml`: SHA-256 до `c2827192…`, после `0f7a47cb…`; production Nginx и check-инфраструктура не менялись.

## 11. Оставшиеся ограничения и откат

- существующий password-лимитер по-прежнему привязан к нормализованному email и после 12 неверных паролей за 5 минут может временно отвечать `429` на шаг пароля (это защита от перебора пароля; бюджет MFA от неё отделён). Это не устраняет возможность DoS именно шага ввода пароля чужим email — вне рамок данного точечного исправления MFA-бюджета;
- source-лимит считается по проверенному IP (через Nginx); распределённая атака с множества IP по-прежнему ограничена только порогами на аккаунт/маршрут. Глобальный лимит на анонимные challenge не вводился, чтобы не создавать общий DoS-бакет;
- локальный native Node v22.13.1 остаётся уязвимым; он теперь отказывается запускать `server.js` с сообщением CVE-2026-111497. Production-контейнер работает на v22.24.0; обновление рабочей станции — отдельная задача, зависимости проекта не обновлялись;
- ZIP защищён AES-256; пароль доступен только через DPAPI текущего Windows-профиля (при утере профиля восстановить пароль нельзя; сам бэкап на VPS остаётся). Внутри ZIP — секреты и дамп, поэтому обращаться с ним нужно как с секретом;
- Nginx и проверочный сайт не изменялись; активное тестирование уязвимостей на публичном стенде не проводилось (только безопасные read-only проверки);
- побочный эффект резерва: успешные проверки второго фактора тоже расходуют общий 12-порог/5 мин на аккаунт (как требуется для недопущения многократных проверок challenge сверх лимита).

**План отката.** DB-миграций нет, поэтому при проблеме достаточно вернуть прежний образ backend и compose: `/srv/sentineldesk-releases/5371de0…/compose.public.before-mfa.yaml` → `/srv/sentineldesk/compose.public.yaml` (старые теги `auth10-api`), затем `desk up -d --no-build --no-deps --wait backend` (старый image `sha256:8a131e…` остаётся загруженным). Полную резервную копию из раздела 3 использовать только при реальной необходимости восстановления данных; слепое восстановление старого дампа поверх рабочей БД недопустимо без оценки потери данных.
