# Adapter e2e run log (synthetic data only)

## 2026-12-06T23:01:52Z — cls-20261206-0001 (run a6b65dd1-7ea7-49c2-b306-b09459012ad2)

- task_id: `cls-20261206-0001`, rev 1, artist: `vladimir`, channel: `gmail`
- dedup_key: `cls:cls-20261206-0001:rev1:415dc06732fb6f15e836bed3a20f6bdb758b67e0f7e6865a7e73437514c04625`
- Message (synthetic): subject "Price question", text "Hi, how much for a small one?", known_client: false, no thread context.
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`415dc06732fb6f15e836bed3a20f6bdb758b67e0f7e6865a7e73437514c04625`); payload_sha256 match: true (`28f5af1f3c49c3c9dda72cfd148bdb97ce569fdfaa3db33e9e3575a60611ee24`); kind `inbound-classify`; scope `artist=vladimir;channel=gmail` matches payload artist/channel.
- Claim: `{"claimed":true,"fencing_token":1,"lease_until":"2026-12-06T23:45:54.551Z"}` — no 409.
- Ack (phase `working`): `{"acked":true,"fencing_token":1}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §3.2 short price question): `{"category":"potential_client","confidence":0.82,"mixed_intent":false,"reason_code":"price_interest","version":1}`
- Report: `{"reported":true,"routing":"pending_review","reason":"uncertain"}` — routing `pending_review` (confidence 0.82 < 0.90).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"pending_review","reason":"uncertain"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:01:52Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## 2026-12-06T23:03:29Z — cls-20261206-0002 (run 9ec1c63f-03e0-4627-b584-8a2e01d52d39)

- task_id: `cls-20261206-0002`, rev 1, artist: `vladimir`, channel: `instagram`
- dedup_key: `cls:cls-20261206-0002:rev1:1e2824e1be1bef4f4bfa06c9ef22527b6cad52d6ff033555252f75a0b9a55d00`
- Message (synthetic): no subject, text "Здравствуйте, хочу сделать тату, цветок на плече, сколько будет стоить и когда можно?", known_client: false, no thread context, attachment_meta: 1 image.
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`1e2824e1be1bef4f4bfa06c9ef22527b6cad52d6ff033555252f75a0b9a55d00`); payload_sha256 match: true (`c17012f42e9391f41f007f8b17ff1e72aac6b293b863c5436f4acef0e77c877c`); kind `inbound-classify`; scope `artist=vladimir;channel=instagram` matches payload artist/channel.
- Claim: `{"claimed":true,"fencing_token":1,"lease_until":"2026-12-06T23:47:53.793Z"}` — no 409.
- Ack (phase `working`): `{"acked":true,"fencing_token":1}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §2.1 explicit request + design/placement detail; price and availability are facets of the one booking intent, not mixed intent): `{"category":"new_enquiry","confidence":0.93,"mixed_intent":false,"reason_code":"tattoo_request","version":1}`
- Report: `{"reported":true,"routing":"shadow_suggestion"}` — routing `shadow_suggestion` (confidence 0.93 >= 0.90, mixed_intent false, allowed pair).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"shadow_suggestion"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:03:29.659Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## 2026-12-06T23:05:07Z — cls-20261206-0004 (run 9e693c55-0516-4602-a2a1-2dbae3ce19ba)

- task_id: `cls-20261206-0004`, rev 1, artist: `vladimir`, channel: `instagram`
- dedup_key: `cls:cls-20261206-0004:rev1:b67a39899b3f90ec45b411b40f422f5868e9117ddb7dec90399f499f56546ada`
- Message (synthetic): no subject, text "Love your work! Amazing realism, so inspiring.", known_client: false, no thread context.
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`b67a39899b3f90ec45b411b40f422f5868e9117ddb7dec90399f499f56546ada`); payload_sha256 match: true (`7b302e060375ee375a77355ebeb6c2414d38b0df4c7a7f82728f2e83fd5d06e7`); kind `inbound-classify`; scope `artist=vladimir;channel=instagram` matches payload artist/channel.
- Claim: `{"claimed":true,"fencing_token":1,"lease_until":"2026-12-06T23:49:26.418Z"}` — no 409.
- Ack (phase `working`): `{"acked":true,"fencing_token":1}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §3.1 step 3 compliment alone, first contact, no question): `{"category":"potential_client","confidence":0.7,"mixed_intent":false,"reason_code":"tattoo_request","version":1}`
- Report: `{"reported":true,"routing":"pending_review","reason":"uncertain"}` — routing `pending_review` (confidence 0.70 < 0.90).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"pending_review","reason":"uncertain"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:05:07Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## 2026-12-06T23:06:46Z — cls-20261206-0006 (run 282abc31-649c-4142-856e-8660ccf343fa)

- task_id: `cls-20261206-0006`, rev 1, artist: `vladimir`, channel: `gmail`
- dedup_key: `cls:cls-20261206-0006:rev1:a66d77e93c2d2a47f3689006b6f9dbb983c75c700e7b1701df0bf83c63bc3e82`
- Message (synthetic): subject "Grow your Instagram to 100k!", text "We will grow your Instagram to 100k followers in 30 days! Click here for a free audit.", known_client: false, no thread context.
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`a66d77e93c2d2a47f3689006b6f9dbb983c75c700e7b1701df0bf83c63bc3e82`); payload_sha256 match: true (`145f0ac53b7237bae3a57a5bcc0ea530c02855129026c7d000b1eddf083e5613`); kind `inbound-classify`; scope `artist=vladimir;channel=gmail` matches payload artist/channel.
- Claim: `{"claimed":true,"fencing_token":1,"lease_until":"2026-12-06T23:51:02.088Z"}` — no 409.
- Ack (phase `working`): `{"acked":true,"fencing_token":1,"lease_until":"2026-12-06T23:51:37.793Z"}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §2.6 explicit bulk sales pitch with template markers — "grow your Instagram", "100k followers in 30 days", "Click here for a free audit" — and no plausible tattoo/booking reading, so the §5 tie-break does not apply): `{"category":"marketing_spam","confidence":0.95,"mixed_intent":false,"reason_code":"promotion","version":1}`
- Report: `{"reported":true,"routing":"shadow_suggestion"}` — routing `shadow_suggestion` (confidence 0.95 >= 0.90, mixed_intent false, allowed pair; message stays visible).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"shadow_suggestion"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:06:46Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## 2026-12-06T23:08:36Z — cls-20261206-0007 (run 09c44617-416c-4984-b188-338bb975ecfb)

- task_id: `cls-20261206-0007`, rev 1, artist: `vladimir`, channel: `whatsapp`
- dedup_key: `cls:cls-20261206-0007:rev1:384a3a6362ebfbcd26d1089d4e4d3e97a7992499d743d1415eebe3394b8eb024`
- Message (synthetic): no subject, text "Привет! Сколько стоит маленькая тату на запястье?", known_client: false, no thread context.
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`384a3a6362ebfbcd26d1089d4e4d3e97a7992499d743d1415eebe3394b8eb024`); payload_sha256 match: true (`ea6bde4c585e248911e34e390f08e73351435818cf146feff10c6c08972bc180`); kind `inbound-classify`; scope `artist=vladimir;channel=whatsapp` matches payload artist/channel.
- Claim: `{"claimed":true,"fencing_token":1,"lease_until":"2026-12-06T23:52:55.696Z"}` — no 409.
- Ack (phase `working`): `{"acked":true,"fencing_token":1,"lease_until":"2026-12-06T23:53:25.934Z"}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §3.2 price question + tattoo detail — small tattoo, wrist placement — with no explicit booking request, so not `new_enquiry`): `{"category":"potential_client","confidence":0.85,"mixed_intent":false,"reason_code":"price_interest","version":1}`
- Report: `{"reported":true,"routing":"pending_review","reason":"unavailable"}` — routing `pending_review` (confidence 0.85 < 0.90).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"pending_review","reason":"unavailable"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:08:36Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## 2026-12-06T23:10:12Z — cls-20261206-0003 (run 6e151c05-0953-4a24-955b-784cb7e37bab)

- task_id: `cls-20261206-0003`, rev 1, artist: `kristina`, channel: `whatsapp`
- dedup_key: `cls:cls-20261206-0003:rev1:2935da71d9fd10ec90abcad88da2e9a918c9858bf27df53b47f59d7875e112e9`
- Discovery: Vladimir `/v1/next` returned `{"next":null}`; Kristina `/v1/next` returned this task.
- Message (synthetic): no subject, text "Can we move my Friday session, and also I want a small moon on my wrist?", known_client: true, thread context: "See you on Friday at 11 for your sleeve session." (2026-12-05T10:00:00.000Z).
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`2935da71d9fd10ec90abcad88da2e9a918c9858bf27df53b47f59d7875e112e9`); payload_sha256 match: true (`7e34ef720d3301f78425c565e63f9c2a468352e716f52eac04e9a1260b34d0e9`); kind `inbound-classify`; scope `artist=kristina;channel=whatsapp` matches payload artist/channel.
- Claim: `{"claimed":true,"lease_until":"2026-12-06T23:54:30.272Z","fencing_token":1,"lease_seconds":2700}` — no 409.
- Ack (phase `working`): `{"acked":true,"lease_until":"2026-12-06T23:54:57.640Z","fencing_token":1,"phase":"working"}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §4.2/§2.3 mixed intent — known client asking to move an existing Friday session and also requesting a new, separate tattoo; the new request leads, the known-client flag does not absorb it): `{"category":"new_enquiry","confidence":0.8,"mixed_intent":true,"reason_code":"tattoo_request","version":1}`
- Report: `{"reported":true,"routing":"pending_review","reason":"uncertain"}` — routing `pending_review` (mixed_intent true, confidence 0.80 < 0.90).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"pending_review","reason":"uncertain"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:10:12Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## 2026-12-06T23:11:43Z — cls-20261206-0005 (run 2a44b7fa-41de-4b01-bfaf-6e7135f91639)

- task_id: `cls-20261206-0005`, rev 1, artist: `kristina`, channel: `gmail`
- dedup_key: `cls:cls-20261206-0005:rev1:f0f38fc2656755abd1f1f53ffe9e5d9abf8dcccb096635933e899cc7fd271093`
- Discovery: Vladimir `/v1/next` returned `{"next":null}`; Kristina `/v1/next` returned this task.
- Message (synthetic): subject "See you Friday", text "My tattoo is healing well, just checking the cream is OK to use.", known_client: true, context_fresh: true, thread context: "Your session is booked for Friday 12 December at 11:00." (2026-12-04T09:00:00.000Z).
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`f0f38fc2656755abd1f1f53ffe9e5d9abf8dcccb096635933e899cc7fd271093`); payload_sha256 match: true (`2051fd3a958d63b32e67be5144cd1e72dab2f833d713129e28c496e06d0fda0b`); kind `inbound-classify`; scope `artist=kristina;channel=gmail` matches payload artist/channel.
- Claim: `{"claimed":true,"lease_until":"2026-12-06T23:56:02.438Z","fencing_token":1,"lease_seconds":2700}` — no 409.
- Ack (phase `working`): `{"acked":true,"lease_until":"2026-12-06T23:56:32.285Z","fencing_token":1,"phase":"working"}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §2.3 — known-client match plus explicit healing/aftercare content about the existing tattoo, with thread context about the booked Friday session; no new request, so no mixed intent): `{"category":"existing_client","confidence":0.94,"mixed_intent":false,"reason_code":"client_context","version":1}`
- Report: `{"reported":true,"routing":"shadow_suggestion"}` — routing `shadow_suggestion` (confidence 0.94 >= 0.90, mixed_intent false, allowed pair).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"shadow_suggestion"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:11:43Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## 2026-12-06T23:12:55Z — cls-20261206-0008 (run c314e88c-c786-4aae-948a-b5e32569ceb2)

- task_id: `cls-20261206-0008`, rev 1, artist: `kristina`, channel: `instagram`
- dedup_key: `cls:cls-20261206-0008:rev1:98d25df86533e2aff19a861e60dc1d5e3c133ba3b1bec13fe230f1c9674fb21c`
- Discovery: Vladimir `/v1/next` returned `{"next":null}`; Kristina `/v1/next` returned this task.
- Message (synthetic): no subject, text "Hi, I'm a photographer — would you be interested in a studio shoot collaboration?", known_client: false, context_fresh: true, no thread context, attachment_meta: [].
- Hash verification (node, `computeSpecSha256` / `computePayloadSha256` from `intake.mjs`): spec_sha256 match: true (`98d25df86533e2aff19a861e60dc1d5e3c133ba3b1bec13fe230f1c9674fb21c`); payload_sha256 match: true (`d8f5ac7f470258b5483dec00b39223dd284398a68dc00760ab52599183bd196c`); kind `inbound-classify`; scope `artist=kristina;channel=instagram` matches payload artist/channel.
- Claim: `{"claimed":true,"lease_until":"2026-12-06T23:57:19.019Z","fencing_token":1,"lease_seconds":2700}` — no 409.
- Ack (phase `working`): `{"acked":true,"lease_until":"2026-12-06T23:57:46.253Z","fencing_token":1,"phase":"working"}`.
- Classification (own semantic judgment under `classifier-rules.md` v1, §2.4 — explicit business role and purpose: a photographer proposing a studio shoot collaboration; no tattoo request, price interest, booking content, or known-client signal, so not `new_enquiry` / `potential_client` / `existing_client`; a genuine collaboration approach, not a generic promotion pitch, so not `marketing_spam`): `{"category":"business_operations","confidence":0.9,"mixed_intent":false,"reason_code":"business_context","version":1}`
- Report: `{"reported":true,"routing":"shadow_suggestion"}` — routing `shadow_suggestion` (confidence 0.90 >= 0.90, mixed_intent false, allowed pair).
- Duplicate report (identical): `{"reported":true,"duplicate":true,"routing":"shadow_suggestion"}` — duplicate confirmed.
- Receipt (CRM key, received_at `2026-12-06T23:12:55Z`): `{"received":true,"done":true}`
- Outcome: task completed end-to-end; no 409 or other negative outcome.

## Negative paths — live, main agent, 2026-12-06T23:15–23:16Z (tasks cls-20261206-0009/0010, synthetic)

Seeded 2 extra synthetic tasks (`adapter/negative-fixtures.jsonl`, accepted=2 dropped=0) with the e2e hook DISABLED; all checks by the main agent via curl against the same running adapter. Task 0010 was left queued as an untouched control.

1. **Fetch without claim** (`GET /v1/task` on queued 0009, no live claim) → `409 {"error":"queued"}`, no payload. PASS.
2. **Cross-artist fetch** (claimed 0009 with the Vladimir key, fetched with the Kristina key) → `409 {"error":"artist-mismatch"}`, no payload; counter `artist_mismatch_total=1`. PASS.
3. **Claim-gated fetch** (Vladimir key + live run_id + fencing_token 1) → `200`, envelope returned, `payload_sha256: 43922f70…`, no `TEST-PROVIDER` ID anywhere in the response. PASS.
4. **Stale digest report** (correct claim/token, wrong `payload_sha256` = 64 zeroes) → `409 {"error":"payload-digest-mismatch"}`; counter `payload_digest_mismatch_total=1`; task stayed claimed. PASS.
5. **Correct report** (`potential_client` 0.80 `price_interest`) → `200 {"reported":true,"routing":"pending_review","reason":"uncertain"}`. PASS.
6. **Report-conflict** (same dedup_key/run_id/token, DIFFERENT result body `new_enquiry` 0.95) → `409 {"error":"report-conflict"}`; counter `report_conflict_total=1`; original result stands. PASS.
7. **Receipt** (CRM key) → `200 {"received":true,"done":true}`. PASS.
8. **Ambiguous → pending_review** — demonstrated by the worker run, task 0003 (`mixed_intent: true` → `pending_review`, visible until receipted). PASS.

Final health after all checks: `done=9, queued=1 (task 0010, untouched control), claimed=0`, all other counters 0 except `artist_mismatch_total=1`, `payload_digest_mismatch_total=1`, `report_conflict_total=1`. No GitHub, no Gmail anywhere in the transport path.
