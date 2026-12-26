"""Synthetic-only receiver and Mac transport metadata contract exercises."""
import hashlib, importlib.util, io, json, os, pathlib, stat, tempfile, unittest
from unittest.mock import patch

def load(name):
    p=pathlib.Path(__file__).with_name(name)
    spec=importlib.util.spec_from_file_location(name,p)
    m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m

receiver=load('private-crm-vps-backup-receiver.py')
restore=load('private-crm-local-restore.py')

class TransportTest(unittest.TestCase):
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
if __name__=='__main__': unittest.main()
