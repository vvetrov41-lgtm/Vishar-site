"""Proof only on the named freshly migrated disposable rollout stack.

Uses the promoted rollback fixture up to enrollment, commits synthetic rows
in the local stack, then two separate connections exercise actual receipts
and the private pause barrier. Never run against a hosted database.
"""
import os
import re
import subprocess
import sys
import time
from pathlib import Path
assert os.environ.get('VISHAR_DISPOSABLE_ROLLOUT_PROOF')=='yes'
container='supabase_db_vishar-1608-rollout'
assert subprocess.check_output(['docker','inspect','--format','{{.Name}}',container],text=True).strip()=='/'+container
base=['docker','exec','-i',container,'psql','-U','postgres','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1']
def sql(s):
 return subprocess.check_output(base,input=s,text=True,stderr=subprocess.STDOUT).strip()
def check(c,label):
 assert c,label
 print('PASS '+label,flush=True)
fixture=Path(sys.argv[1]).read_text()
assert fixture.startswith('-- Permanent readable booking integration. Synthetic rollback only.') and fixture.rstrip().endswith('rollback;')
marker="-- Prove the fixture really selects the intended channel"
assert fixture.count(marker)==1
prefix=fixture.split(marker)[0]
assert "separate owner enrollment succeeds" in prefix
if '--resume' in sys.argv:
 assert sql("select count(*) from public.clients where id='c7121111-1111-4111-8111-111111111111';")=='1'
 assert sql('select count(*) from public.clients;')=='1'
 assert sql('select count(*) from crm_private.booking_card_whatsapp_payloads;')=='0'
 assert sql('select enabled and enqueue_enabled from crm_private.readable_booking_route_authority;')=='t'
else:
 assert sql('select count(*) from public.clients;')=='0'
 out=sql("create extension if not exists pgtap with schema extensions;\nset search_path=public,extensions,pg_catalog;\n"+prefix+"\nselect * from finish(true);\ncommit;")
 assert 'not ok' not in out and '1..17' in out,out
 check(True,'17 synthetic setup assertions')
receipt="""select set_config('request.jwt.claims',
 '{"sub":"c7111111-1111-4111-8111-111111111111","role":"authenticated"}',true);
select public.record_grouped_session_deposit_receipt(
 'c7151111-1111-4111-8111-111111111111','[{"session_id":"c7141111-1111-4111-8111-111111111111","amount":100},{"session_id":"c7142222-2222-4222-8222-222222222222","amount":120},{"session_id":"c7143333-3333-4333-8333-333333333333","amount":80}]'::jsonb,300,'studio_direct');"""
pause="""select crm_private.readable_booking_rollout_private(
 'a1111111-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111111',1,false);"""
def hold(s):
 p=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
 p.stdin.write('begin;\n'+s+'\n\\echo READY\n');p.stdin.flush()
 lines=[]
 while True:
  line=p.stdout.readline()
  if not line:raise RuntimeError(''.join(lines))
  if line.strip()=='READY':return p,'\n'.join(lines)
  lines.append(line.strip())
def finish(p,commit):
 p.stdin.write(('commit' if commit else 'rollback')+';\n\\q\n');p.stdin.flush()
 assert p.wait(timeout=10)==0
def blocked(s):
 result=subprocess.run(base,input="begin;\nset local lock_timeout='250ms';\n"+s+"\nrollback;",text=True,capture_output=True)
 return result.returncode!=0 and 'lock timeout' in result.stderr
p,out=hold(pause)
contender=None
try:
 check('"enqueue_enabled": false' in out,'pause holds exclusive route lock')
 # The real receipt may catch a lock-timeout exception inside its delivery
 # handler. Observe actual blocking, then let the normal transaction resume.
 contender=subprocess.Popen(base,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
 contender.stdin.write("begin;\nset local statement_timeout='12s';\nset local application_name='v5-rollout-contender';\n"+receipt+
 "\nselect 'chosen='||template_name from crm_private.booking_card_whatsapp_payloads;\nrollback;\n")
 contender.stdin.close()
 waiting=False
 for _ in range(20):
  if sql("select exists(select 1 from pg_stat_activity where application_name='v5-rollout-contender' and cardinality(pg_blocking_pids(pid))>0);")=='t':
   waiting=True;break
  if contender.poll() is not None:break
  time.sleep(.1)
 check(waiting,'actual receipt waits on uncommitted pause')
finally:
 finish(p,True)
if contender is not None:
 result=contender.stdout.read()
 assert contender.wait(timeout=15)==0,result
 check('chosen=booking_card_tattoo_cash_v4' in result and 'chosen=booking_card_tattoo_cash_group_3_v5' not in result,
       'receipt after committed pause uses v4, not v5')
check(sql('select count(*) from crm_private.booking_card_whatsapp_payloads;')=='0','rolled back contender leaves no payload')
assert '"enqueue_enabled": true' in sql(pause.replace(',1,false)',',1,true)'))
p,out=hold(receipt)
try:
 check(blocked(pause),'pause cannot miss an uncommitted actual v5 receipt')
finally:finish(p,True)
check(sql("select count(*) from crm_private.booking_card_whatsapp_payloads where template_name='booking_card_tattoo_cash_group_3_v5';")=='1','exactly one v5 receipt committed')
out=sql(pause)
check('"active_jobs": 1' in out and '"safe_to_disable_worker": false' in out,'pause after receipt sees pending v5 and blocks disable')
check(sql('select enabled and not enqueue_enabled from crm_private.readable_booking_route_authority;')=='t','pause retained delivery authority')
print('8 concurrency checks passed; setup 17/17. No provider calls.',flush=True)
