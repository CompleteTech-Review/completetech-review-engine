import os
import shutil
from pathlib import Path
import subprocess
import tempfile
import unittest

SCANNER = Path(__file__).resolve().parents[1] / 'scan_staged_secrets.py'
HOOK = Path(__file__).resolve().parents[2] / '.githooks/pre-commit'


class StagedSecretTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.git('init', '-q')
        self.git('config', 'user.email', 'test@example.invalid')
        self.git('config', 'user.name', 'Test')

    def git(self, *args, check=True):
        return subprocess.run(['git', *args], cwd=self.root, check=check,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def write(self, name, data):
        (self.root / name).write_bytes(data)
        self.git('add', '--', name)

    def scan(self):
        return subprocess.run(['python3', str(SCANNER)], cwd=self.root,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def test_staged_secret_survives_unstaged_cleanup_and_output_is_safe(self):
        name = 'strange\n\x1b[31mname'
        marker = b'synthetic-credential-value'
        self.write(name, b'GITHUB_WEBHOOK_SECRET=' + marker + b'\n')
        (self.root / name).write_bytes(b'GITHUB_WEBHOOK_SECRET=\n')
        result = self.scan()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'credential-assignment', result.stderr)
        self.assertNotIn(marker, result.stderr + result.stdout)
        self.assertNotIn(b'\x1b', result.stderr + result.stdout)
        self.assertIn(b'\\n', result.stderr)

    def test_staged_clean_ignores_dirty_worktree(self):
        self.write('sample', b'GITHUB_WEBHOOK_SECRET=\n')
        (self.root / 'sample').write_bytes(b'GITHUB_WEBHOOK_SECRET=synthetic\n')
        self.assertEqual(self.scan().returncode, 0)

    def test_assignments_keys_references_and_private_keys(self):
        for data in (b'export STRIPE_WEBHOOK_SECRET="synthetic"\n',
                     b'"AWS_SECRET_ACCESS_KEY": "synthetic",\n',
                     b'DATABASE_URL=postgres://user:synthetic@host/db\n',
                     b'-----BEGIN ' + b'RSA PRIVATE KEY-----\n'):
            with self.subTest(data=data):
                self.write('sample', data)
                self.assertNotEqual(self.scan().returncode, 0)
        for data in (b'GITHUB_WEBHOOK_SECRET=\n', b'GITHUB_WEBHOOK_SECRET=""\n',
                     b'GITHUB_WEBHOOK_SECRET=${SECRET_VALUE}\n',
                     b'GITHUB_WEBHOOK_SECRET=arn:aws:secretsmanager:region:123:secret:name\n',
                     b'# GITHUB_WEBHOOK_SECRET=synthetic\n', b'GITHUB_PRIVATE_KEY_PATH=/run/secrets/key\n'):
            with self.subTest(data=data):
                self.write('sample', data)
                self.assertEqual(self.scan().returncode, 0)

    def test_rename_and_deletion(self):
        self.write('old', b'GITHUB_WEBHOOK_SECRET=synthetic\n')
        self.git('commit', '-qm', 'baseline')
        self.git('mv', 'old', 'new')
        self.assertNotEqual(self.scan().returncode, 0)
        self.git('rm', '-q', '-f', 'new')
        self.assertEqual(self.scan().returncode, 0)

    def test_missing_blob_fails_without_leaking_git_diagnostics(self):
        self.write('sample', b'clean\n')
        oid = self.git('rev-parse', ':sample').stdout.strip().decode()
        obj = self.root / '.git/objects' / oid[:2] / oid[2:]
        obj.unlink()
        result = self.scan()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'error', result.stderr.lower())

    def test_hook_blocks_commit_and_allows_clean_index(self):
        (self.root / 'scripts').mkdir()
        (self.root / '.githooks').mkdir()
        shutil.copy(SCANNER, self.root / 'scripts/scan_staged_secrets.py')
        shutil.copy(HOOK, self.root / '.githooks/pre-commit')
        self.git('config', 'core.hooksPath', '.githooks')
        self.write('sample', b'STRIPE_WEBHOOK_SECRET=synthetic\n')
        rejected = self.git('commit', '-qm', 'blocked', check=False)
        self.assertNotEqual(rejected.returncode, 0)
        self.assertIn(b'credential-assignment', rejected.stderr)
        self.write('sample', b'STRIPE_WEBHOOK_SECRET=\n')
        self.git('commit', '-qm', 'allowed')

    def test_missing_git_fails_closed(self):
        result = subprocess.run(['/usr/bin/python3', str(SCANNER)], cwd=self.root,
                                env={**os.environ, 'PATH': ''},
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'error', result.stderr.lower())

    def test_hook_is_executable(self):
        self.assertTrue(os.access(HOOK, os.X_OK))


if __name__ == '__main__':
    unittest.main()
