"""Offline checks for the database partition and its required aggregate."""
import os
from pathlib import Path
import re
import subprocess
import unittest

WORKFLOW = Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml'
TEXT = WORKFLOW.read_text(encoding='utf-8')


def job(name):
    match = re.search(rf'^  {re.escape(name)}:\n(.*?)(?=^  [\w-]+:\n|\Z)', TEXT, re.M | re.S)
    if not match:
        raise AssertionError(f'missing job {name}')
    return match.group(1)


class DatabasePartitionTests(unittest.TestCase):
    def test_aggregate_results(self):
        aggregate = job('database')
        self.assertIn('name: Database migrations', aggregate)
        self.assertIn('needs: [database-work, database-operators, planner-operator, database-owned]', aggregate)
        self.assertIn('if: ${{ always() }}', aggregate)
        dependencies = {'DATABASE_RESULT': 'database-work', 'OPERATORS_RESULT': 'database-operators',
                        'PLANNER_RESULT': 'planner-operator', 'OWNED_RESULT': 'database-owned'}
        for var, dep in dependencies.items():
            self.assertIn(f'{var}: ${{{{ needs.{dep}.result }}}}', aggregate)
        script = re.search(r'        run: \|\n((?:          .*\n)+)', aggregate).group(1)
        def run(values):
            env = {key: value for key, value in os.environ.items() if key not in dependencies}
            env.update(values)
            return subprocess.run(['bash', '-e', '-c', script], env=env, check=False).returncode
        success = dict.fromkeys(dependencies, 'success')
        self.assertEqual(run(success), 0)
        for var in dependencies:
            for result in ('failure', 'cancelled', 'skipped', ''):
                with self.subTest(variable=var, result=result or 'missing'):
                    values = success.copy()
                    if result:
                        values[var] = result
                    else:
                        del values[var]
                    self.assertNotEqual(run(values), 0)

    def test_partition_commands_and_setup(self):
        migration, operators = job('database-work'), job('database-operators')
        for part in (migration, operators):
            self.assertIn('timeout-minutes: 10', part)
            self.assertIn('sudo apt-get install -y postgresql-16 postgresql-contrib util-linux', part)
            self.assertIn('CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin', part)
            self.assertNotIn('continue-on-error:', part)
        self.assertIn('image: postgres:16-alpine', migration)
        self.assertIn('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public', migration)
        migration_commands = ['tsx test/support/catalog-baseline.ts --inventory', 'pnpm --filter @ctr/db test',
                              'tsx test/support/catalog-baseline.ts --check', 'pnpm idempotency:audit',
                              'pnpm db:migrate', 'pnpm db:fixtures --target ci']
        positions = [migration.index(command) for command in migration_commands]
        self.assertEqual(positions, sorted(positions))
        commands = ['test/authorization-integration.test.ts', 'test/identity-integration.test.ts',
                    'test/persisted-mock.integration.test.ts', 'test/snapshot-admission.integration.test.ts',
                    '@ctr/installations test:integration', 'test/operator-integration.test.ts']
        for command in commands:
            with self.subTest(command=command):
                self.assertEqual(operators.count(command), 1)
                self.assertNotIn(command, migration)
        for flag in ("CTR_FIXTURE_TESTS: '1'", "CTR_INSTALLATION_INTEGRATION: '1'",
                     "CTR_REGISTRY_DATABASE_TESTS: '1'"):
            self.assertIn(flag, operators)
        self.assertEqual(migration.count('pnpm db:fixtures --target ci'), 2)
        self.assertIn("DB_TESTS_REQUIRED: '1'", migration)

    def test_owned_gate_is_an_unconditional_prerequisite(self):
        owned = job('database-owned')
        self.assertIn('timeout-minutes: 20', owned)
        self.assertIn('sudo apt-get install -y postgresql-16 postgresql-contrib util-linux', owned)
        self.assertIn('CTR_TEST_PG_BINDIR: /usr/lib/postgresql/16/bin', owned)
        self.assertIn('pnpm --filter @ctr/db^... -r build', owned)
        self.assertIn('pnpm --filter @ctr/db verify:owned --temp-root /tmp --archive-dir "$RUNNER_TEMP/owned-db-verification"', owned)
        self.assertNotIn('continue-on-error:', owned)
        # Failure evidence is auxiliary. Every preceding setup/verification step
        # and the job itself must still run without an added conditional.
        diagnostic = '      - name: Retain failed owned database evidence\n'
        self.assertEqual(owned.count(diagnostic), 1)
        gate, archive = owned.split(diagnostic)
        self.assertNotIn('if:', gate)
        self.assertNotIn('      - name:', archive)
        self.assertIn('if: ${{ failure() }}', archive)
        self.assertIn('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', archive)
        self.assertIn('name: owned-database-failure-${{ github.run_id }}-${{ github.run_attempt }}', archive)
        self.assertIn('path: ${{ runner.temp }}/owned-db-verification/', archive)
        self.assertIn('if-no-files-found: warn', archive)
        self.assertIn('retention-days: 1', archive)
        self.assertEqual(archive.count('path:'), 1)
        for condition in (
            '    if: ${{ false }}\n',
            '        if: ${{ false }}\n',
        ):
            with self.subTest(unauthorized_condition=condition):
                with self.assertRaises(AssertionError):
                    self.assertNotIn('if:', condition + gate)


if __name__ == '__main__':
    unittest.main()
