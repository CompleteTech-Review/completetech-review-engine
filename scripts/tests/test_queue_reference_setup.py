"""Exercise the queue workflow's concurrent setup without Docker or network access."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / '.github/workflows/queue-reference.yml'


class QueueReferenceSetupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.job = yaml.safe_load(WORKFLOW.read_text())['jobs']['reference']
        cls.steps = {step['name']: step for step in cls.job['steps']}
        cls.setup = cls.steps['Install dependencies, build and start LocalStack']['run']

    def run_setup(self, failure=''):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            (path / 'docker').write_text('''#!/bin/bash
set -e
printf 'docker %s\\n' "$1" >> "$TEST_DIR/log"
if [[ "$1" == pull ]]; then
  # The pull cannot finish until setup has reached the build.
  for i in {1..100}; do
    [[ -e "$TEST_DIR/build" || -e "$TEST_DIR/install_failed" ]] && break
    sleep 0.02
  done
  [[ -e "$TEST_DIR/build" || -e "$TEST_DIR/install_failed" ]]
fi
[[ "$FAILURE" != "$1" ]]
''')
            (path / 'pnpm').write_text('''#!/bin/bash
set -e
printf 'pnpm %s\\n' "$1" >> "$TEST_DIR/log"
if [[ "$1" == install && "$FAILURE" == install ]]; then
  touch "$TEST_DIR/install_failed"
  exit 1
fi
if [[ "$1" == exec ]]; then
  touch "$TEST_DIR/build"
  [[ "$FAILURE" != build ]]
fi
''')
            for name in ('docker', 'pnpm'):
                (path / name).chmod(0o755)
            env = dict(os.environ, PATH=f'{path}:{os.environ["PATH"]}', TEST_DIR=temp,
                       FAILURE=failure, LOCALSTACK_CONTAINER='test-container')
            result = subprocess.run(['bash', '-eo', 'pipefail', '-c', self.setup], env=env,
                                    capture_output=True, text=True, timeout=10)
            return result.returncode, (path / 'log').read_text().splitlines()

    def test_success_overlaps_pull_and_build_and_starts_container(self):
        code, log = self.run_setup()
        self.assertEqual(code, 0)
        self.assertCountEqual(log, ['docker pull', 'docker run', 'pnpm install', 'pnpm exec'])

    def test_failures_propagate(self):
        for failure in ('pull', 'run', 'install', 'build'):
            with self.subTest(failure=failure):
                code, log = self.run_setup(failure)
                self.assertNotEqual(code, 0)
                self.assertIn('docker pull', log)
                if failure == 'pull':
                    self.assertNotIn('docker run', log)

    def test_readiness_and_cleanup_are_bounded_and_required(self):
        self.assertNotIn('services', self.job)
        ready = self.steps['Wait for the actual local SQS service']['run']
        self.assertIn('for attempt in {1..60}', ready)
        self.assertIn('--max-time 2 http://127.0.0.1:4566/_localstack/health', ready)
        self.assertIn('exit 1', ready)
        cleanup = self.steps["Remove this job's LocalStack container"]
        self.assertEqual(cleanup['if'], 'always()')
        self.assertIn('docker rm -f "$LOCALSTACK_CONTAINER"', cleanup['run'])
        self.assertIn('--force --concurrency=2', self.setup)
        self.assertEqual(self.setup.count('localstack/localstack:4.2.0'), 2)


if __name__ == '__main__':
    unittest.main()
