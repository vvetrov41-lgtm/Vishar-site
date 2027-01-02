"""Synthetic-only receiver and Mac transport metadata contract exercises."""
import hashlib, importlib.util, io, json, os, pathlib, stat, tempfile, unittest
from unittest.mock import patch

def load(name):
    p=pathlib.Path(__file__).with_name(name)
    spec=importlib.util.spec_from_file_location(name,p)
    m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m

receiver=load('private-crm-vps-backup-receiver.py')
restore=load('private-crm-local-restore.py')
probe=load('private-crm-backup-connection-probe.py')

class TransportTest(unittest.TestCase):
    def test_probe_outcome_only_categorical(self):
        passed = b"connected\nsnapshot_pass\nidentity_pass\nbackend_ssl_pass\nrollback_pass\n"
        self.assertEqual(probe.outcome(0,passed,b''),('complete','pass'))
        self.assertEqual(probe.outcome(2,b'',b'password authentication failed for sensitive role'),('authentication_or_connection','authentication_rejected'))
        self.assertEqual(probe.outcome(2,b'',b'certificate verify failed: hidden details'),('authentication_or_connection','tls_certificate_failed'))
        self.assertEqual(probe.outcome(2,b'connected\n',b'permission denied secret'),('snapshot','permission_denied'))
        self.assertEqual(probe.outcome(0,b'connected\nsnapshot_pass\nidentity_fail\n',b''),('identity','check_failed'))
        self.assertEqual(probe.outcome(0,b'connected\nsnapshot_pass\nidentity_pass\nbackend_ssl_fail\n',b''),('backend_ssl','check_failed'))
        self.assertEqual(probe.outcome(0,b'connected\nprivate value\n',b''),('snapshot','unexpected_output'))
        self.assertEqual(probe.outcome(0,passed+b'private value\n',b''),('complete','unexpected_output'))
        self.assertEqual(probe.outcome(2,b'',b'unrecognized raw private details'),('authentication_or_connection','unknown_failure'))
    def test_pinned_nix_pg17_toolchain(self):
        self.assertEqual(restore.PGBIN, '/nix/var/nix/profiles/default/bin/')
        versions = '\n'.join(f'{tool} (PostgreSQL) 17.6' for tool in restore.PG_TOOLS).encode()
        with patch.object(restore,'run',return_value=type('Result',(),{'stdout':versions})()) as command:
            restore.verify_image_toolchain()
            args = command.call_args.args[0]
            self.assertIn('--network',args); self.assertIn('none',args); self.assertIn('--pull=never',args)
            self.assertEqual(args[-1],restore.PGBIN)
            self.assertIn(restore.IMAGE,args)
        with patch.object(restore,'run',return_value=type('Result',(),{'stdout':versions.replace(b'17.6',b'16.6')})()):
            with self.assertRaises(RuntimeError): restore.verify_image_toolchain()
    def test_memory_only_restore_isolation(self):
        self.assertEqual(restore.RESTORE_MEMORY, 2 * 1024**3)
        self.assertEqual(set(restore.RESTORE_TMPFS), {'/tmp','/run','/var/lib/postgresql/data','/etc/postgresql-custom'})
        info = {'HostConfig': {'Memory':restore.RESTORE_MEMORY,'MemorySwap':restore.RESTORE_MEMORY,
                 'Tmpfs':dict(restore.RESTORE_TMPFS),'Binds':None,'Mounts':None}, 'Mounts': []}
        self.assertTrue(restore.memory_only_config(info))
        self.assertFalse(restore.memory_only_config({**info,'Mounts':[{'Type':'volume','Destination':'/var/lib/postgresql/data'}]}))
        self.assertFalse(restore.memory_only_config({**info,'HostConfig':{**info['HostConfig'],'MemorySwap':0}}))
        self.assertFalse(restore.memory_only_config({**info,'HostConfig':{**info['HostConfig'],'Binds':['/host:/var/lib/postgresql/data']}}))
        result = type('Result',(),{'stdout':b'0\ntmpfs\ntmpfs\ntmpfs\ntmpfs\n'})()
        with patch.object(restore,'run',return_value=result) as command:
            restore.verify_memory_runtime('synthetic')
            self.assertIn('memory.swap.max',command.call_args.args[0][-1])
        with patch.object(restore,'run',return_value=type('Result',(),{'stdout':b'max\ntmpfs\ntmpfs\ntmpfs\ntmpfs\n'})()):
            with self.assertRaises(RuntimeError): restore.verify_memory_runtime('synthetic')
    def test_restore_database_ownership_exact(self):
        platform = 'database_owner\t["postgres", "postgres"]\npublic_schema_owner_acl\t["public", "pg_database_owner", false, [["pg_database_owner", "pg_database_owner", "CREATE", false]]]\n'
        before=b"postgres|supabase_admin|pg_database_owner"
        after=b"postgres|postgres|pg_database_owner|true"
        from unittest.mock import Mock
        query=Mock(side_effect=[before,b"",after])
        with patch.object(restore,'verify_memory_runtime') as isolated:
            restore.restore_database_owner('synthetic',platform,query)
            isolated.assert_called_once_with('synthetic')
        self.assertEqual(query.call_args_list[1].args[0],b"ALTER DATABASE postgres OWNER TO postgres;")
        self.assertEqual(query.call_count,3)
        wrong=Mock(return_value=b"postgres|other|pg_database_owner")
        with patch.object(restore,'verify_memory_runtime'):
            with self.assertRaises(RuntimeError): restore.restore_database_owner('synthetic',platform,wrong)
        self.assertEqual(wrong.call_count,1)
        bad=Mock()
        for drift in (platform.replace('["postgres", "postgres"]','["postgres", "other"]'),
                      platform.replace('pg_database_owner','supabase_admin'),
                      platform.splitlines()[0], platform+platform):
            with self.assertRaises(RuntimeError): restore.restore_database_owner('synthetic',drift,bad)
        bad.assert_not_called()
    def test_receiver_one_use_cap_and_hash(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d); data=b'age-encryption.org/v1\n'+b'x'*2048
            receipt=receiver.receive(io.BytesIO(data),p,'a'*32,4096,'b'*64,'c'*64,'d'*64,receiver.utc_now())
            self.assertEqual(receipt['encrypted_sha256'],hashlib.sha256(data).hexdigest())
            self.assertEqual(receipt['encrypted_bytes'],len(data))
            self.assertEqual(json.loads((p/'receiver-receipt.json').read_bytes()),receipt)
            with self.assertRaises(Exception): receiver.receive(io.BytesIO(data),p,'a'*32,4096,'b'*64,'c'*64,'d'*64,receiver.utc_now())
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)
            with self.assertRaises(Exception): receiver.receive(io.BytesIO(data),p,'a'*32,2048,'b'*64,'c'*64,'d'*64,receiver.utc_now())
            self.assertFalse((p/'database.zip.age').exists())
            self.assertFalse((p/'receiver-receipt.json').exists())
    def test_attempt_directory_is_durable_before_first_read(self):
        synced=[]; real_fsync=os.fsync
        def record_sync(fd):
            synced.append(stat.S_ISDIR(os.fstat(fd).st_mode))
            real_fsync(fd)
        class CheckedStream(io.BytesIO):
            def read(self,*args):
                self_test.assertIn(True,synced,"attempt lock directory must be fsynced before any read")
                return super().read(*args)
        self_test=self
        with tempfile.TemporaryDirectory() as d, patch.object(receiver.os,'fsync',side_effect=record_sync):
            receiver.receive(CheckedStream(b'age-encryption.org/v1\n'+b'x'*2048),pathlib.Path(d),
                             'a'*32,4096,'b'*64,'c'*64,'d'*64)
    def test_receipt_binding(self):
        side={"version":1,"transfer_nonce":"a"*32,"encrypted_sha256":"e"*64,"encrypted_bytes":2048,"received_at":"2026-12-26T14:00:01Z","receiver_script_sha256":"b"*64,"upload_key_fingerprint_sha256":"c"*64,"vps_host_key_sha256":"d"*64}
        inside={"transfer_nonce":"a"*32,"receiver_script_sha256":"b"*64,"upload_key_fingerprint_sha256":"c"*64,"vps_host_key_sha256":"d"*64}
        out=restore.combine_vps_receipts(inside,side)
        self.assertEqual(out['receiver_receipt_sha256'],restore.sha(restore.canonical(side)))
        self.assertEqual(out['runner_receipt_sha256'],restore.sha(restore.canonical(inside)))
        self.assertEqual(out['encrypted_sha256'],'e'*64)
        with self.assertRaises(Exception): restore.combine_vps_receipts({**inside,'transfer_nonce':'f'*32},side)
    def test_backup_stage_is_not_interchangeable(self):
        def receipt(pin, **extra):
            return {"ledger_count":pin[0],"ledger_head":pin[1],"ledger_sha256":pin[2],**extra}
        stage=restore.STAGES["clef_context"]
        self.assertTrue(restore.receipt_matches_stage(receipt(stage,stage="clef_context"),"clef_context"))
        self.assertTrue(restore.receipt_matches_stage(receipt(restore.HISTORIC),None))
        for value,name in ((receipt(stage),"clef_context"),(receipt(stage,stage="clef_context"),None),
                           (receipt(restore.HISTORIC,stage="clef_context"),"clef_context"),
                           (receipt(restore.HISTORIC),"clef_context"),(receipt(restore.HISTORIC,stage=None),None)):
            self.assertFalse(restore.receipt_matches_stage(value,name))
        capture=load('private-crm-encrypted-backup.py')
        self.assertEqual(capture.STAGES["clef_context"],stage)
        self.assertEqual(capture.STAGES[None],restore.HISTORIC)
    def test_photo_scope_custody_stage_and_rehearsal(self):
        stage=restore.STAGES["photo_scope_custody"]
        capture=load('private-crm-encrypted-backup.py')
        self.assertEqual(capture.STAGES["photo_scope_custody"],stage)
        receipt={"stage":"photo_scope_custody","ledger_count":stage[0],"ledger_head":stage[1],"ledger_sha256":stage[2]}
        self.assertTrue(restore.receipt_matches_stage(receipt,"photo_scope_custody"))
        self.assertFalse(restore.receipt_matches_stage(receipt,"clef_context"))
        self.assertFalse(restore.receipt_matches_stage({**receipt,"stage":"clef_context"},"photo_scope_custody"))
        old=dict(tables=0,rls=0,table_owners=0,table_grants=0,table_policies=0,private_functions=0,private_grants=0,
                 wrappers=0,service_only_wrappers=0,triggers=0,all_triggers=0,owner_members=0,pilot_off=True,
                 reservations=6,photo_closed=True,photo_permits=0,photo_events=0,controls_sha256="a"*64)
        after={**old,"tables":1,"rls":1,"table_owners":1,"private_functions":5,"wrappers":4,
               "service_only_wrappers":4,"triggers":2,"all_triggers":2}
        before_manifest=b"synthetic prior";after_manifest=b"synthetic post";migration=b"synthetic migration"
        for drift in ({},{"photo_closed":False},{"photo_permits":1},{"controls_sha256":"b"*64},{"table_grants":1}):
            applied=[]
            def query(sql):
                if sql==b"manifest":return after_manifest if applied else before_manifest
                if sql==b"state":return json.dumps({**after,**drift} if applied else old).encode()
                if sql==b"integrity":return (b"old_table\\t42\n" + (b"crm_private.mcp_image_preview_switch_receipt\\t0\n" if applied else b""))
                if sql==b"select count(*) from crm_private.mcp_image_preview_switch_receipt":return b"0"
                raise AssertionError("unexpected query")
            with patch.multiple(restore,PHOTO_SCOPE_CUSTODY_SQL=restore.sha(migration),
                                PHOTO_SCOPE_CUSTODY_PRIOR_MANIFEST=restore.sha(before_manifest),
                                PHOTO_SCOPE_CUSTODY_MANIFEST=restore.sha(after_manifest)):
                run=lambda:restore.rehearse_photo_scope_custody(migration,query,applied.append,b"state",b"manifest",b"integrity")
                if drift:
                    with self.assertRaises(RuntimeError):run()
                else:run()
                self.assertEqual(applied,[migration])
    def test_reel_manual_stage_exact_dormant_rehearsal(self):
        stage=restore.STAGES["reel_manual_observation"]
        capture=load('private-crm-encrypted-backup.py')
        self.assertEqual(capture.STAGES["reel_manual_observation"],stage)
        receipt={"stage":"reel_manual_observation","ledger_count":stage[0],"ledger_head":stage[1],"ledger_sha256":stage[2]}
        self.assertTrue(restore.receipt_matches_stage(receipt,"reel_manual_observation"))
        self.assertFalse(restore.receipt_matches_stage(receipt,"photo_scope_custody"))
        self.assertFalse(restore.receipt_matches_stage({**receipt,"ledger_count":505},"reel_manual_observation"))
        before=b"synthetic prior"; after=b"synthetic post"; migration=b"synthetic migration"
        for drift in (None,"prior_nonempty","post_nonempty","counts","manifest"):
            applied=[]
            def query(sql):
                if sql==b"manifest": return (b"wrong" if drift=="manifest" else after) if applied else before
                if sql==restore.REEL_MANUAL_STATE:
                    return (b"1|0|1" if drift=="post_nonempty" else b"0|0|1") if applied else (b"1|0|0" if drift=="prior_nonempty" else b"0|0|0")
                if sql==b"integrity": return b"changed" if applied and drift=="counts" else b"same"
                raise AssertionError("unexpected query")
            with patch.multiple(restore,REEL_MANUAL_SQL=restore.sha(migration),REEL_MANUAL_PRIOR_MANIFEST=restore.sha(before),REEL_MANUAL_MANIFEST=restore.sha(after)):
                run=lambda:restore.rehearse_reel_manual_observation(migration,query,applied.append,b"manifest",b"integrity")
                if drift:
                    with self.assertRaises(RuntimeError):run()
                else:run()
                self.assertEqual(applied,[] if drift=="prior_nonempty" else [migration])
if __name__=='__main__': unittest.main()
