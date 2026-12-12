"""Real local Storage HTTP; synthetic installed CRM only, no hosted URLs/keys."""
import base64, hashlib, json, re, subprocess, sys, urllib.request, urllib.error, uuid
from pathlib import Path

HERE=Path(__file__).resolve().parent
ROOT=Path(sys.argv[1]).resolve()
BASE='f48fd04b4e5ae5ba648397eb118335e21c552322'
DB='supabase_db_vishar-1591-installed'
API='http://127.0.0.1:57321'
def run(*args, **kw): return subprocess.run(args,check=True,text=True,capture_output=True,**kw).stdout
assert run('git','-C',str(ROOT),'rev-parse','HEAD').strip()==BASE
assert 'project_id = "vishar-1591-installed"' in (ROOT/'supabase/config.toml').read_text()
assert 'port = 57321' in (ROOT/'supabase/config.toml').read_text()
def db(sql):
    return run('docker','exec','-i',DB,'psql','-U','postgres','-d','postgres','-X','-Atq','-v','ON_ERROR_STOP=1',input=sql).strip()
assert db('select count(*) from supabase_migrations.schema_migrations;')=='452'
assert db("select (to_regclass('crm_private.reference_byte_probe_manifest') is null)::text;")=='true', 'fresh isolated DB required'
env=run('supabase','status','-o','env',cwd=ROOT)
def get_env(name):
    m=re.search(r'^'+name+r'="?([^"\n]+)"?$',env,re.M)
    assert m, 'missing local '+name
    return m.group(1)
key=get_env('SERVICE_ROLE_KEY')
assert get_env('API_URL')==API
anon=get_env('ANON_KEY')
# Use only the local development service key, never print or persist it.
def http(bucket,path,method='GET',data=None,token=key,content='image/png',public=False,with_type=False):
    prefix='/storage/v1/object/public/' if public else '/storage/v1/object/'
    h={'apikey':anon,'Authorization':'Bearer '+token,'Content-Type':content,'x-upsert':'false'}
    try:
        with urllib.request.urlopen(urllib.request.Request(API+prefix+bucket+'/'+path,data=data,method=method,headers=h),timeout=25) as r:
            # Bound source reads; oversize is rejected before any destination write.
            result=(r.status,r.read(4*1024*1024+1))
            return (*result,r.headers.get_content_type()) if with_type else result
    except urllib.error.HTTPError as e:
        result=(e.code,e.read(1000))
        return (*result,e.headers.get_content_type()) if with_type else result
passed=0
def ok(label,condition):
    global passed
    assert condition,label
    passed+=1
    print('PASS',label,flush=True)
# The existing fixture creates stored-message metadata only; do NOT fake object
# rows here. Real Storage API will create its own rows after actual upload.
setup=(HERE/'installed-source-scope-setup.sql').read_text()
setup='\n'.join(l for l in setup.splitlines() if not l.startswith('insert into storage.objects'))
setup=setup.replace('create temporary table probe_ids','create table crm_private.reference_byte_probe_ids').replace('on probe_ids','on crm_private.reference_byte_probe_ids').replace('into probe_ids','into crm_private.reference_byte_probe_ids').replace('from probe_ids','from crm_private.reference_byte_probe_ids')
# This table is synthetic and only exists in the disposable DB.
db(setup+'\n'+(HERE/'source-scope-candidate.sql').read_text()+'\n'+(HERE/'storage-byte-candidate.sql').read_text()+'\ncommit;')
a='a1111111-1111-4111-8111-111111111111'
c=db("select id from crm_private.reference_byte_probe_ids where k='client1';")
m='e1591000-0000-4000-8000-000000000001'
m2='e1591000-0000-4000-8000-000000000002'
m5='e1591000-0000-4000-8000-000000000005'
actor='f1591000-0000-4000-8000-000000000001'
def op(sql,who=actor):
    claims=json.dumps({'sub':who,'role':'authenticated'})
    return db("begin; select set_config('request.jwt.claims','"+claims+"',true); "+sql+"; commit;").splitlines()[-1]
def prepare(message,request):
    return op(f"select coalesce(crm_private.reference_byte_probe_prepare('{a}','{c}','{message}','{request}')::text,'none')")
def start(g):
    return op(f"select coalesce(crm_private.reference_byte_probe_start('{g}'),'none')")
def cancel(g): return op(f"select crm_private.reference_byte_probe_cancel('{g}')")
def finish(g,d): return op(f"select crm_private.reference_byte_probe_finish('{g}','{d}')")
def path(message): return 'artists/'+a+'/messages/'+message+'.png'
# Resolve through the actual private helper, then check the actual HTTP bytes
# with the canonical Worker magic-byte function from the pinned checkout.
def validated_source(message):
    source=op(f"select coalesce((select storage_path from crm_private.client_reference_message_source_candidate('{a}','{c}','{message}')),'none')")
    if source=='none': return 'source_denied',None
    status,body,mime=http('communication-media',source,with_type=True)
    if status!=200: return 'source_unavailable',None
    if not 0<len(body)<=4*1024*1024: return 'size',None
    module=(ROOT/'workers/lib/validation.js').as_uri()
    sniff=subprocess.run(['node','--input-type=module','-e',
       'import {readFileSync} from "node:fs"; import {sniffImageType} from '+json.dumps(module)+'; console.log(sniffImageType(readFileSync(0))||"invalid")'],
       input=body,check=True,capture_output=True).stdout.decode().strip()
    ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}.get(sniff)
    if not ext or sniff!=mime or not source.endswith('.'+ext): return 'type',None
    return 'ok',body
png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9XcAAAAASUVORK5CYII=')
digest=hashlib.sha256(png).hexdigest()
for message,data in [(m,png),(m2,b'not an image'),(m5,png+b'x'*(4*1024*1024))]:
    status,_=http('communication-media',path(message),'POST',data)
    assert 200<=status<300, 'fixture upload HTTP '+str(status)
ok('actual synthetic source uploaded',http('communication-media',path(m))==(200,png))
ok('private source not public',http('communication-media',path(m),token=anon,public=True)[0]>=400)
ok('anonymous private source read denied',http('communication-media',path(m),token=anon)[0]>=400)
k1=str(uuid.uuid4()); k2=str(uuid.uuid4())
ok('default-off refuses prepare',prepare(m,k1)=='none')
db('update crm_private.reference_byte_probe_gate set enabled=true;')
g1=prepare(m,k1); uuid.UUID(g1)
p1=start(g1); assert p1!='none'
ok('same key stable generation',prepare(m,k1)==g1)
ok('new key cannot duplicate active source',prepare(m,k2)=='none')
# Disable before first external write; the trusted caller must refuse the
# returned path. No write is attempted with its privileged Storage key.
db('update crm_private.reference_byte_probe_gate set enabled=false;')
ok('disabled before write denies admission',start(g1)=='none')
ok('no object before admitted write',http('crm-files',p1)[0]>=400)
db('update crm_private.reference_byte_probe_gate set enabled=true;')
# Admission occurred before cancellation; perform the previously admitted
# request after cancellation to model delayed external completion.
assert start(g1)==p1
ok('cancel terminal',cancel(g1)=='cancelled')
status,_=http('crm-files',p1,'POST',png)
ok('late real upload arrives',200<=status<300)
ok('late object cannot revive cancelled generation',finish(g1,digest)=='cancelled')
g2=prepare(m,k2); uuid.UUID(g2); p2=start(g2)
ok('new generation has distinct path',g1!=g2 and p1!=p2 and p2!='none')
ok('old object cannot satisfy new generation',finish(g2,digest)=='not_verified')
# Actual copy from source: bound size, validate magic, use the received bytes.
reason,bytes_in=validated_source(m)
ok('actual source passes canonical MIME and magic-byte check',reason=='ok' and bytes_in==png)
status,_=http('crm-files',p2,'POST',bytes_in)
ok('real target copy succeeds',200<=status<300)
status,bytes_out=http('crm-files',p2)
ok('actual target readback digest matches',status==200 and hashlib.sha256(bytes_out).hexdigest()==digest)
ok('immutable no-upsert rejects duplicate write',http('crm-files',p2,'POST',b'changed')[0]>=400)
ok('ready after verified readback',finish(g2,digest)=='ready')
ok('retry finalize returns ready',finish(g2,digest)=='ready')
ok('late cancellation cannot remove ready',cancel(g2)=='ready')
ok('original and both independent target objects preserved',all(http(bucket,p)==(200,png) for bucket,p in [('communication-media',path(m)),('crm-files',p1),('crm-files',p2)]))
ok('target is not publicly readable',http('crm-files',p2,token=anon,public=True)[0]>=400)
# Bad MIME/signature and oversize source: actual transport bytes are refused
# by the trusted caller before destination preparation or write.
ok('stored non-image rejected by signature',validated_source(m2)==('type',None))
ok('source above 4 MiB rejected by bound',validated_source(m5)==('size',None))
ok('no invalid or oversize target manifest',db(f"select count(*) from crm_private.reference_byte_probe_manifest where message_id in ('{m2}','{m5}');")=='0')
ok('one ready reference and one cancelled record retained',db("select count(*) from crm_private.reference_byte_probe_manifest where state='ready';")=='1' and db("select count(*) from crm_private.reference_byte_probe_manifest where state='cancelled';")=='1')
ok('no direct API access to private helper',db("select (not has_function_privilege('authenticated','crm_private.reference_byte_probe_finish(uuid,text)','EXECUTE') and not has_function_privilege('anon','crm_private.reference_byte_probe_finish(uuid,text)','EXECUTE') and not has_function_privilege('service_role','crm_private.reference_byte_probe_finish(uuid,text)','EXECUTE'))::text;")=='true')
ok('anonymous target read denied',http('crm-files',p2,token=anon)[0]>=400)
# Revocation after ready must not disclose the durable receipt to an old actor.
db("update public.artist_memberships set is_active=false where profile_id='"+actor+"' and artist_id='"+a+"';")
ok('revoked member cannot finalize or replay ready receipt',finish(g2,digest)=='denied' and prepare(m,k2)=='none')
db("update public.artist_memberships set is_active=true where profile_id='"+actor+"' and artist_id='"+a+"';")
ok('restored valid scope recovers ready receipt',finish(g2,digest)=='ready')
# Source retirement does not make a ready target depend on source visibility.
db("begin; select set_config('request.jwt.claims','{\"role\":\"service_role\"}',true); update public.communication_messages set media_state='unavailable',media_path=null where id='"+m+"'; commit;")
ok('retired source no longer resolves',validated_source(m)==('source_denied',None))
ok('independent ready target survives source retirement',finish(g2,digest)=='ready' and http('crm-files',p2)==(200,png))
print(f'REAL_STORAGE_BYTE_PROBE_PASS {passed}/{passed}: synthetic installed schema, trusted local harness; not product acceptance',flush=True)
