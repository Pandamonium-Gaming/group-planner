import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "receive-backup-secrets.py"
spec = importlib.util.spec_from_file_location("receive_backup_secrets", SCRIPT)
receiver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(receiver)


class ReceiveBackupSecretsTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.directory = Path(self.temporary.name)
        self.directory.chmod(0o700)
        self.values = {
            "GP_BACKUP_RESTIC_PASSWORD": 'synthetic "password"\\$value',
            "GP_BACKUP_R2_ACCESS_KEY": "synthetic-access",
            "GP_BACKUP_R2_SECRET_KEY": "synthetic-secret",
            "GP_BACKUP_DISCORD_WEBHOOK_URL": "https://example.invalid/synthetic",
        }

    def tearDown(self):
        self.temporary.cleanup()

    def payload(self, values=None):
        return json.dumps(self.values if values is None else values).encode()

    def test_installs_private_systemd_environment_with_escaped_values(self):
        receiver.install_secrets(self.payload(), self.directory)
        path = self.directory / "backup-secrets.env"
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(path.read_text(), (
            'GP_BACKUP_RESTIC_PASSWORD="synthetic \\"password\\"\\\\$value"\n'
            'GP_BACKUP_R2_ACCESS_KEY="synthetic-access"\n'
            'GP_BACKUP_R2_SECRET_KEY="synthetic-secret"\n'
            'BACKUP_ALERT_URL="https://example.invalid/synthetic"\n'
        ))
        self.assertEqual([entry.name for entry in self.directory.iterdir()], ["backup-secrets.env"])

    def test_existing_file_is_not_overwritten(self):
        path = self.directory / "backup-secrets.env"
        path.write_text("existing")
        with self.assertRaises(FileExistsError):
            receiver.install_secrets(self.payload(), self.directory)
        self.assertEqual(path.read_text(), "existing")
        self.assertEqual([entry.name for entry in self.directory.iterdir()], ["backup-secrets.env"])

    def test_invalid_payloads_do_not_create_files(self):
        for payload in [
            b"not-json",
            b"x" * (receiver.MAX_PAYLOAD_BYTES + 1),
            self.payload({**self.values, "extra": "value"}),
            self.payload({**self.values, "GP_BACKUP_R2_SECRET_KEY": ""}),
            self.payload({**self.values, "GP_BACKUP_R2_SECRET_KEY": "line\nbreak"}),
            self.payload({**self.values, "GP_BACKUP_R2_SECRET_KEY": "\ud800"}),
        ]:
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                receiver.install_secrets(payload, self.directory)
            self.assertEqual(list(self.directory.iterdir()), [])

    def test_rejects_nonprivate_directory_and_symlink(self):
        self.directory.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "mode 0700"):
            receiver.install_secrets(self.payload(), self.directory)
        self.directory.chmod(0o700)
        link = self.directory / "link"
        link.symlink_to(self.directory, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "mode 0700"):
            receiver.install_secrets(self.payload(), link)
        self.assertFalse((self.directory / "backup-secrets.env").exists())

    def test_rejects_unexpected_ssh_command_without_echoing_input(self):
        result = subprocess.run(
            [sys.executable, str(SCRIPT)], input=self.payload(), capture_output=True,
            env={**os.environ, "SSH_ORIGINAL_COMMAND": "wrong-command"}, check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"Unexpected SSH command", result.stderr)
        self.assertNotIn(b"synthetic", result.stdout + result.stderr)

    def test_accepts_expected_ssh_command_without_echoing_secrets(self):
        output = io.StringIO()
        errors = io.StringIO()
        source = io.TextIOWrapper(io.BytesIO(self.payload()))
        with patch.object(receiver, "DESTINATION", self.directory), \
                patch.dict(os.environ, {"SSH_ORIGINAL_COMMAND": "receive-backup-secrets-v1"}), \
                patch("sys.stdin", source), patch("sys.stdout", output), patch("sys.stderr", errors):
            self.assertEqual(receiver.main(), 0)
        self.assertTrue((self.directory / "backup-secrets.env").is_file())
        self.assertEqual(output.getvalue(), "Backup secret file installed.\n")
        self.assertEqual(errors.getvalue(), "")


if __name__ == "__main__":
    unittest.main()
