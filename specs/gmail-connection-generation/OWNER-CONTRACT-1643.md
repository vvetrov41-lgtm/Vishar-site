# Minimal contract for the #1643 owner (Gmail OAuth callback)

Status: proposal only. Nothing here changes #1643 or the production database.

## Why the consumer alone cannot close the gap

- The callback writes the token envelope (one KV key per artist) before
  `service_set_gmail_integration`. The database cannot see an envelope write.
- If the RPC fails after the write, the database does not change. A scan that began
  before the write still commits (`generation.test.mjs`, case 1: KNOWN GAP).
- On RPC failure the callback deletes the envelope (`deleteRefreshToken`). The
  previous working credential is lost, the connection stays enabled, and nothing
  raises an alert (case 2).
- A clock comparison between `connected_at` and `identity_verified_at` is not
  reliable: Worker and Postgres clocks, and KV propagation, are not one clock.

## Contract (what the owner of #1643 changes)

1. Callback generates `connect_id` (uuid) per successful exchange and writes it into the
   envelope together with the existing fields.
2. `service_set_gmail_integration` takes `p_connect_id uuid` and stores it in
   `artist_integrations.configuration.connect_id` in the same statement that sets
   `identity_verified_at`.
3. On RPC failure the callback restores the previous envelope value (it keeps it in
   memory before the write). It does not delete. If the restore fails, raise an
   alert instead of continuing silently.
4. Consumer (#1572, after #1643 ships): before a scan, the worker reads `connect_id`
   from the database and from the envelope. Scan only when they are equal; otherwise
   skip the mailbox run and report `connect_pending`. The database rotation already
   fences commits from the previous connection.

## Recovery order (for the owner and the operator)

1. Ship (2) and (3) in #1643, and the consumer check (4) in #1572 in that order.
2. Before enabling, verify on an isolated database that a retried callback with a
   failed RPC leaves `envelope.connect_id == configuration.connect_id` after restore.
3. A connection already in `connect_pending` or with a missing envelope is repaired by
   one reconnect (new `connect_id`). The operator restart (`service_restart_gmail_scan`)
   does not repair a missing credential; it only rebinds an enabled connection.
4. Recovery is marked only by a complete scan of the current generation. Neither the
   callback nor a restart marks it.

## Not in scope here

- Google revocation handling is unchanged (existing disable path).
- No second journal: `connect_id` is one field on the existing configuration.

## Read-only карта точек интеграции (базис d831f0c60, без изменений #1643)

Проверено `git show d831f0c60:<file>` и grep по указанным строкам.

### Запись / удаление / чтение envelope

| Место | Операция | Сейчас | Что должно измениться |
|---|---|---|---|
| `workers/gmail-production.js:228` | read `previous` | прежний envelope читается до callback | читать только как входную точку для проверки, не для восстановления |
| `workers/gmail-production.js:239` | write envelope | KV put ДО RPC | писать неизменяемый envelope под ключом поколения; публикация только после DB readback |
| `workers/gmail-production.js:241` | RPC `service_set_gmail_integration` | upsert подключения, `identity_verified_at` | возвращает поколение/connect_id; без них публикация не считается успешной |
| `workers/gmail-production.js:248` | delete при сбое RPC | удаляет даже прежний рабочий envelope | заменить: удалять только envelope СВОЕГО неопубликованного поколения |
| `workers/gmail-production.js:302` | refreshAccessToken (callback/revoke) | читает текущий envelope | сверять поколение envelope с DB-поколением перед использованием |
| `workers/gmail-production.js:310` | RPC `service_disable_gmail_integration` | disable | принимать поколение; отключать только если совпадает |
| `workers/gmail-production.js:316` | delete при revoke | удаляет текущий envelope | удалять только envelope с совпавшим поколением |
| `workers/gmail-operator-api.js:175/185/191` | refresh / disable / delete | то же | то же; общий хелпер, а не три копии |
| `workers/gmail-complete-discovery-api.js:104/114/120` | refresh / disable / delete | то же | то же |
| `workers/lib/google-gmail.js:104` `tokenKey` | ключ KV `gmail:token:<artistId>` | один ключ на артиста, без версии | добавить ключ с поколением; старый ключ читать как legacy до миграции |
| `workers/lib/google-gmail.js:111/117/122/169` | store/delete/load/refresh | без CAS и версии | общий авторитетный слой выбора envelope |
| `workers/gmail-metadata-snapshot.js` (наша ветка) | refresh → resume/stage | читает envelope через refreshAccessToken | сверять `resume.generation` с поколением envelope |

### Авторитетная сторона в БД (наша ветка, миграция 20261216090000)

- `crm_private.gmail_connection_generation`: поколение на подключение; ротация на каждом переходе `is_enabled` и на изменении `identity_verified_at`.
- `service_begin_gmail_scan` / `service_resume_gmail_scan` / `service_stage_gmail_scan_chunk` / `service_commit_gmail_inbox_reconciliation`: все проверяют поколение под `FOR UPDATE`.
- `service_restart_gmail_scan`: ротация поколения без провайдера и токенов.

Эти RPC сами не публикуют envelope; контракт с #1643 должен добавить: поле `generation` (или `connect_id`) в envelope и в ответ `service_set_gmail_integration`.

### Минимальный контракт (вместо restore-on-error)

1. Callback: envelope пишется под новым ключом поколения, не перезаписывая текущий. Публикация через RPC.
2. Если RPC вернул ошибку или ответ потерян: НЕ восстанавливать прежний envelope. Сделать readback: если в БД стоит наше поколение, подключение опубликовано; если нет — удалить только envelope этого поколения.
3. Все потребители (refresh, operator, discovery, background, booking) сверяют поколение envelope с БД. Расхождение → отказ, не использовать.
4. Revoke/disable: передавать поколение; DB отключает только совпадающее; delete envelope только этого поколения.
5. Миграция: legacy-ключ `gmail:token:<artistId>` читается, пока не появится поколенческий; запись новых envelope только по поколенческому ключу.

### Совместимость и границы

- Нет изменений в #1643, базе, production, деплое или доступе к Gmail.
- activation.md из #1643 остаётся обязательным условием активации: reservation/claim/publish, reader, version-bound revocation, legacy migration, ambiguous receipt recovery. Эта карта не активирует ничего.
- Известный пробел (KNOWN GAP, тест case1 в `generation.test.mjs`): envelope записан, RPC не прошёл, commit старого поколения подтверждает — пока не закрыт без контракта выше.
