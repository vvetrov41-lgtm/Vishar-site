set -eu
initdb -D /tmp/pgprobe -A trust >/dev/null
printf "\nlisten_addresses = ''\nunix_socket_directories = '/tmp'\nshared_buffers = 32MB\nmax_connections = 12\n" >> /tmp/pgprobe/postgresql.conf
pg_ctl -D /tmp/pgprobe -l /tmp/pgprobe.log -w start >/dev/null
trap 'pg_ctl -D /tmp/pgprobe -m fast stop >/dev/null' EXIT
q() { PGOPTIONS='-c search_path=probe,public' psql -h /tmp -U postgres -d postgres -X -Atq -v ON_ERROR_STOP=1 -c "$1"; }
psql -h /tmp -U postgres -d postgres -X -q -v ON_ERROR_STOP=1 -f /tmp/setup.sql
# Same key: concurrent calls get identical durable generation.
q "begin; select prepare('operator','a','c','source1','same'); select pg_sleep(1); commit;" >/tmp/a &
a=$!
sleep .15
q "select prepare('operator','a','c','source1','same')" >/tmp/b &
b=$!
wait "$a"; wait "$b"
test "$(head -1 /tmp/a)" = "$(cat /tmp/b)"
test "$(q "select count(*) from manifest where source='source1'")" = 1
echo 'PASS concurrent same-key replay'
# Different keys, same target/source: first committed prepare wins.
q "begin; select prepare('operator','a','c','source2','different1'); select pg_sleep(1); commit;" >/tmp/a &
a=$!
sleep .15
q "select prepare('operator','a','c','source2','different2')" >/tmp/b &
b=$!
wait "$a"; wait "$b"
test "$(cat /tmp/b)" = active_exists
test "$(q "select count(*) from manifest where source='source2' and state='pending'")" = 1
echo 'PASS concurrent different-key duplicate source'
# Cancel locks the generation first; late finalize cannot revive.
g=$(q "select prepare('operator','a','c','source3','race1')")
q "insert into object_meta select path,67,'image/png',true from manifest where generation='$g'"
q "begin; select cancel_ref('operator','$g'); select pg_sleep(1); commit;" >/tmp/a &
a=$!
sleep .15
q "select finish('operator','$g')" >/tmp/b &
b=$!
wait "$a"; wait "$b"
test "$(cat /tmp/b)" = cancelled
test "$(q "select state from manifest where generation='$g'")" = cancelled
echo 'PASS cancel-first vs finalize'
# Finalize locks first; late cancel cannot remove ready state.
g=$(q "select prepare('operator','a','c','source4','race2')")
q "insert into object_meta select path,67,'image/png',true from manifest where generation='$g'"
q "begin; select finish('operator','$g'); select pg_sleep(1); commit;" >/tmp/a &
a=$!
sleep .15
q "select cancel_ref('operator','$g')" >/tmp/b &
b=$!
wait "$a"; wait "$b"
test "$(cat /tmp/b)" = ready
test "$(q "select state from manifest where generation='$g'")" = ready
echo 'PASS finalize-first vs cancel'
echo 'CONCURRENCY_MODEL_PASS 4/4; synthetic PostgreSQL model only'
