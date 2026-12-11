#!/bin/bash
# Offline only. Verify no wait cycle against the installed completion queue.
set -euo pipefail
C="$1"
case "$C" in wa-receipt-real-[0-9]*) ;; *) exit 2;; esac
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
R=77777777-7777-4777-8777-777777777777
q(){ docker exec "$C" psql -X -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -Atq -c "$1"; }
g(){ q "set request.jwt.claims='{\"role\":\"service_role\"}'; set role service_role; $1"; }
for kind in image audio; do
 if [ "$kind" = image ]; then
  event=wamid.SYNTHETICMEDIAPIC01
  jobtable=communication_media_jobs
  item='{"from":"447700910060","id":"wamid.SYNTHETICMEDIAPIC01","timestamp":"1786778700","type":"image","image":{"id":"123456789021","caption":"synthetic caption"},"context":{"concurrency":true}}'
 else
  event=wamid.SYNTHETICMEDIAVOICE1
  jobtable=whatsapp_audio_transcription_jobs
  item='{"from":"447700910060","id":"wamid.SYNTHETICMEDIAVOICE1","timestamp":"1786778700","type":"audio","audio":{"id":"123456789022"},"context":{"concurrency":true}}'
 fi
 g "select wa_candidate.gateway_capture('$R',1,repeat('2',64),'200000000002','100000000002',jsonb_build_array(jsonb_build_object('kind','signed_change_v1','change',jsonb_build_object('field','messages','value',jsonb_build_object('metadata',jsonb_build_object('phone_number_id','100000000002'),'messages',jsonb_build_array('$item'::jsonb))))))" >/dev/null
 read -r ID F < <(g "select receipt_id||' '||fence from wa_candidate.gateway_claim('$R',1,repeat('2',64))")
 test "$(g "select wa_candidate.gateway_process('$R',1,repeat('2',64),$ID,$F)")" = transferred
 read -r ID F < <(g "select receipt_id||' '||fence from wa_candidate.gateway_claim('$R',1,repeat('2',64))")
 MID=$(q "select id from public.communication_messages where provider_message_id='$event'")
 BEFORE=$(q "select c.updated_at::text from public.communication_conversations c join public.communication_messages m on m.conversation_id=c.id where m.id='$MID'")
 # Lock exactly the installed media job, as the completion RPC does.
 # The advisory marker is observable only after the row lock has been taken.
 q "begin; select id from crm_private.$jobtable where communication_message_id='$MID' for update; select pg_advisory_xact_lock(1609143); select pg_sleep(3); commit" > "$T/holder" & HOLDER=$!
 ready=0
 for n in $(seq 1 30); do
  # Quoting-independent probe; the lock is held iff try-lock returns false.
  if [ "$(q 'select pg_try_advisory_xact_lock(1609143)')" = f ]; then ready=1;break;fi
  sleep .05
 done
 test "$ready" = 1
 set +e
 g "set statement_timeout='1s'; set lock_timeout=0; select wa_candidate.gateway_process('$R',1,repeat('2',64),$ID,$F)" > "$T/result" 2>&1
 rc=$?
 set -e
 wait "$HOLDER"
 test "$rc" -ne 0
 if ! grep -q 'could not obtain lock on row' "$T/result"; then cat "$T/result"; exit 1; fi
 test "$(q "select state from wa_candidate.receipts where id=$ID")" = leased
 test "$(q "select c.updated_at::text from public.communication_conversations c join public.communication_messages m on m.conversation_id=c.id where m.id='$MID'")" = "$BEFORE"
 echo "PASS media concurrency: $kind contested job fails immediately and rolls back canonical upsert"
 test "$(g "select wa_candidate.gateway_process('$R',1,repeat('2',64),$ID,$F)")" = committed
 test "$(q "select count(*) from crm_private.$jobtable where communication_message_id='$MID' and state='done'")" = 1
 echo "PASS media concurrency: $kind retry after release keeps exactly one completed job"
done
