"""Offline checks for the database partition and its required aggregate."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

import yaml

WORKFLOW = Path(__file__).resolve().parents[2] / '.github/workflows/ci.yml'
TEXT = WORKFLOW.read_text(encoding='utf-8')


def job(name):
    match = re.search(rf'^  {re.escape(name)}:\n(.*?)(?=^  [\w-]+:\n|\Z)', TEXT, re.M | re.S)
    if not match:
        raise AssertionError(f'missing job {name}')
    return match.group(1)


class DatabasePartitionTests(unittest.TestCase):
    def test_operator_parallel_failures(self):
        steps = yaml.safe_load(TEXT)['jobs']['database-operators']['steps']
        joined = next(step for step in steps if 'planner-service.integration' in step.get('run', ''))
        queue = next(step for step in steps if 'planner-queue.integration' in step.get('run', ''))
        self.assertLess(steps.index(joined), steps.index(queue))
        self.assertEqual(joined['shell'], 'bash')
        # Stub only the test processes. Rendezvous proves overlap without timing assumptions.
        stub = r"""
        pnpm() {
          case "$*" in
            *planner-service.integration*) suite=planner; peer=worker; flag=$CTR_PLANNER_DATABASE_TESTS ;;
            *persisted-mock.integration*) suite=worker; peer=planner; flag=$CTR_FIXTURE_TESTS ;;
            *test:integration*) suite=installation; peer=planner; flag=$CTR_INSTALLATION_INTEGRATION ;;
            *operator-integration*) suite=registry; peer=worker; flag=$CTR_REGISTRY_DATABASE_TESTS ;;
            *planner-queue.integration*) suite=queue; peer=queue; flag=$CTR_PLANNER_DATABASE_TESTS ;;
            *) return 3 ;;
          esac
          echo "$suite:$flag"
          touch "$RUNNER_TEMP/$suite"
          for attempt in {1..100}; do
            [[ -f "$RUNNER_TEMP/$peer" ]] && break
            sleep 0.01
          done
          [[ -f "$RUNNER_TEMP/$peer" ]] || return 4
          [[ "$FAIL" != "$suite" ]]
        }
        node() {
          echo "validate:${3##*/}"
          [[ "$FAIL" != validate ]]
        }
        """
        for step, suites, report in (
            (joined, ['planner', 'installation', 'worker', 'registry'], 'planner-service.json'),
            (queue, ['queue'], 'planner-queue.json'),
        ):
            for failure in ['', *suites, 'validate']:
                with self.subTest(step=step['name'], failure=failure), tempfile.TemporaryDirectory() as root:
                    result = subprocess.run(
                        ['bash', '-eo', 'pipefail', '-c', stub + step['run']],
                        env={'RUNNER_TEMP': root, 'FAIL': failure, **step.get('env', {})},
                        text=True, capture_output=True, timeout=5,
                    )
                    self.assertEqual(result.returncode == 0, not failure, result.stderr)
                    if not failure:
                        self.assertCountEqual(result.stdout.splitlines(),
                                              [*(f'{suite}:1' for suite in suites), f'validate:{report}'])
                    elif step is joined and failure in ('planner', 'installation', 'validate'):
                        self.assertIn('registry:1', result.stdout)

    def test_only_pr_runs_cancel_older_ci(self):
        self.assertEqual(yaml.safe_load(TEXT)['concurrency'], {
            'group': 'ci-${{ github.workflow }}-${{ github.event_name == \'pull_request\' && github.ref || github.run_id }}',
            'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
        })

    def test_aggregate_results(self):
        aggregate = job('database')
        parsed_database = yaml.safe_load(TEXT)['jobs']['database']
        self.assertIn('name: Database migrations', aggregate)
        self.assertEqual(
            parsed_database['needs'],
            [
                'database-work',
                'database-work-2',
                'database-operators',
                'database-owned',
                'database-owned-2',
            ],
        )
        self.assertIn('if: ${{ always() }}', aggregate)
        dependencies = {'DATABASE_RESULT': 'database-work', 'DATABASE_SHARD_2_RESULT': 'database-work-2',
                        'OPERATORS_RESULT': 'database-operators',
                        'OWNED_RESULT': 'database-owned',
                        'OWNED_SHARD_2_RESULT': 'database-owned-2'}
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
            for result in ('failure', 'cancelled', 'skipped', '', 'unexpected', None):
                with self.subTest(variable=var, result='missing' if result is None else result):
                    values = success.copy()
                    if result is not None:
                        values[var] = result
                    else:
                        del values[var]
                    self.assertNotEqual(run(values), 0)

    def test_partition_commands_and_setup(self):
        migration, second, operators = (job('database-work'), job('database-work-2'),
                                        job('database-operators'))
        for part in (migration, second, operators):
            self.assertIn('timeout-minutes: 10', part)
            self.assertIn('sudo apt-get install -y postgresql-16 postgresql-contrib util-linux', part)
            self.assertIn('CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin', part)
            self.assertNotIn('continue-on-error:', part)
        parsed = yaml.safe_load(TEXT)['jobs']
        first_job, second_job = parsed['database-work'], parsed['database-work-2']
        self.assertEqual(first_job['services'], second_job['services'])
        first_steps, second_steps = first_job['steps'], second_job['steps']
        proof = {'name': 'Verify database shard discovery and synthetic dispatch',
                 'run': 'node --test scripts/database-shards.test.mjs'}
        self.assertEqual(first_steps[:len(second_steps)], [*second_steps[:-1], proof])
        self.assertEqual(first_steps[len(second_steps)]['name'], 'Run migration tests')
        proof_owners = [job_id for job_id, definition in parsed.items()
                        for step in definition.get('steps', []) if step.get('run') == proof['run']]
        self.assertEqual(proof_owners, ['database-work'])
        for index, steps in enumerate((first_steps, second_steps), 1):
            suites = [step for step in steps if step['name'] == 'Run migration tests']
            self.assertEqual(len(suites), 1)
            self.assertEqual(suites[0]['run'],
                             f'pnpm --filter @ctr/db test --config vitest.service.config.ts --maxWorkers=2 --shard={index}/2')
            self.assertEqual(suites[0]['env'], {
                'DATABASE_URL': 'postgres://ctr:ctr@localhost:5432/ctr', 'DB_TESTS_REQUIRED': '1'})
            # The disposable service database is made non-durable before anything uses it.
            self.assertEqual(steps[5]['name'], 'Make the disposable CI database non-durable')
            for setting in ('fsync', 'synchronous_commit', 'full_page_writes'):
                self.assertIn(f"-c 'ALTER SYSTEM SET {setting} = off'", steps[5]['run'])
            self.assertTrue(steps[5]['run'].endswith("-c 'SELECT pg_reload_conf()'"))
            self.assertEqual(steps[6]['name'], 'Provision shared database extension')
            self.assertNotIn('if', first_job if index == 1 else second_job)
            for step in steps:
                self.assertNotIn('if', step)
                self.assertNotIn('continue-on-error', step)
        self.assertEqual(second_steps[-1]['name'], 'Run migration tests')
        self.assertIn('image: postgres:16-alpine', migration)
        self.assertIn('CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA public', migration)
        migration_commands = ['tsx test/support/catalog-baseline.ts --inventory', 'pnpm --filter @ctr/db test',
                              'tsx test/support/catalog-baseline.ts --check', 'pnpm idempotency:audit',
                              'pnpm db:migrate', 'pnpm db:fixtures --target ci']
        positions = [migration.index(command) for command in migration_commands]
        self.assertEqual(positions, sorted(positions))
        commands = ['test/authorization-integration.test.ts', 'test/identity-integration.test.ts',
                    'test/evidence-upload.pg.test.ts',
                    'test/persisted-mock.integration.test.ts', 'test/snapshot-admission.integration.test.ts',
                    'test/mock-ledger.test.mjs', 'test/observed-mock.pg.test.mjs',
                    '@ctr/installations test:integration', 'test/operator-integration.test.ts']
        for command in commands:
            with self.subTest(command=command):
                self.assertEqual(operators.count(command), 1)
                self.assertNotIn(command, migration)
        for flag in ("CTR_FIXTURE_TESTS: '1'", "CTR_INSTALLATION_INTEGRATION=1",
                     "CTR_REGISTRY_DATABASE_TESTS=1", "CTR_PLANNER_DATABASE_TESTS=1"):
            self.assertIn(flag, operators)
        self.assertEqual(migration.count('pnpm db:fixtures --target ci'), 2)
        self.assertIn("DB_TESTS_REQUIRED: '1'", migration)

    def test_owned_gate_is_an_unconditional_prerequisite(self):
        parsed = yaml.safe_load(TEXT)['jobs']
        first_owned, second_owned = parsed['database-owned'], parsed['database-owned-2']
        first_steps, second_steps = first_owned['steps'], second_owned['steps']
        self.assertEqual(first_steps[:-3], second_steps[:-2])
        self.assertEqual(first_steps[-2], {
            'name': 'Require installation suspension proofs to pass',
            'env': {'CTR_TEST_PG_BINDIR': '/usr/lib/postgresql/16/bin'},
            'run': 'pnpm --filter @ctr/db exec tsx test/support/run-installation-proofs.ts',
        })
        self.assertEqual(first_owned['env'], {'NODE_COMPILE_CACHE': '/tmp/ctr-node-compile-cache'})
        self.assertEqual(second_owned['env'], {'NODE_COMPILE_CACHE': '/tmp/ctr-node-compile-cache'})
        expected_artifacts = {
            'database-owned': (
                1,
                'owned-database-failure-${{ github.run_id }}-${{ github.run_attempt }}',
            ),
            'database-owned-2': (
                2,
                'owned-database-shard-2-failure-${{ github.run_id }}-${{ github.run_attempt }}',
            ),
        }
        for job_id, (index, artifact_name) in expected_artifacts.items():
            with self.subTest(job_id=job_id):
                owned = job(job_id)
                self.assertIn('timeout-minutes: 20', owned)
                self.assertIn('sudo apt-get install -y postgresql-16 postgresql-contrib util-linux', owned)
                self.assertIn('CTR_TEST_PG_BINDIR: /usr/lib/postgresql/16/bin', owned)
                self.assertIn('pnpm --filter @ctr/db^... -r build', owned)
                verify_step = parsed[job_id]['steps'][-3 if index == 1 else -2]
                self.assertIn(
                    f'pnpm --filter @ctr/db verify:owned --temp-root /tmp --archive-dir "$RUNNER_TEMP/owned-db-verification" --shard {index}/2',
                    verify_step['run'],
                )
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
                self.assertIn(f'name: {artifact_name}', archive)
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
