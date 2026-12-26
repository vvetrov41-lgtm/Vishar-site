"""Targeted local owner-backup regression; synthetic only, no DB or credentials."""
import importlib.util
import pathlib
import unittest
import tempfile

SCRIPT = pathlib.Path(__file__).with_name("private-crm-encrypted-backup.py")
spec = importlib.util.spec_from_file_location("owner_backup", SCRIPT)
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)

class BackupTests(unittest.TestCase):
    def test_auth_categories_only(self):
        self.assertEqual(backup.connection_result(1, b'password authentication failed for user "postgres"\nSECRET'), "authentication_rejected")
        self.assertEqual(backup.connection_result(1, b'SSL error: certificate verify failed\nSECRET'), "tls_certificate_failed")
        self.assertEqual(backup.connection_result(1, b'fe_sendauth: no password supplied'), "password_required")
        self.assertEqual(backup.connection_result(1, b'connection timed out'), "connection_unavailable")
        self.assertEqual(backup.connection_result(1, b'unknown SECRET'), "connection_failed")
        self.assertEqual(backup.connection_result(0, b''), "authenticated")

    def test_receipt_uses_exact_source_and_run(self):
        with tempfile.TemporaryDirectory() as directory:
            ciphertext = pathlib.Path(directory) / "database.zip.age"
            ciphertext.write_bytes(b"age-encryption.org/v1\n" + b"x" * 2048)
            source = "a" * 40
            run = "b" * 32
            receipt = backup.build_receipt(source, run, "2026-12-26T12:00:00Z", ciphertext,
                "age1synthetic", b"manifest", b"aggregate", b"platform", "pg_dump (PostgreSQL) 17.12", "1.4.0")
            self.assertEqual(receipt["source_sha"], source)
            self.assertEqual(receipt["local_run_id"], run)
            self.assertEqual(receipt["encrypted_sha256"], backup.sha(ciphertext.read_bytes()))
            self.assertEqual(receipt["encrypted_bytes"], ciphertext.stat().st_size)
            self.assertEqual(receipt["backup_script_sha256"], backup.sha(SCRIPT.read_bytes()))

if __name__ == "__main__":
    unittest.main()
