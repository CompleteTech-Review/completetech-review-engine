import json
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CHECK = ROOT / 'scripts/check_tenant_isolation.mjs'
FILES = {
    'sql.json': {'packages/db/test/tenant-table-matrix.pg.test.ts': 'requires an explicit fixture for every tenant table and a justified global exception for every other table'},
    'cache.json': {
        'packages/github-app/test/token-cache.test.ts': 'isolates a different installation scope',
        'packages/github-app/test/installation-client.test.ts': 'caches only until the exact 60-second margin and isolates bindings',
    },
    'queue.json': {'apps/worker/test/task-routing.test.ts': 'routes producer and worker together, separate from other tenants and unconfigured workers'},
    'identity.json': {
        'apps/api/test/identity-service.test.ts': 'denies a cross-tenant target and audits in the verified tenant',
        'apps/api/test/identity-integration.test.ts': 'joins actual protocol, restricted stores and API lifecycle without trusting tenant claims',
    },
    'privacy.json': {'packages/observability/test/privacy.test.ts': 'retains only fixed attribute categories and booleans'},
}


class ReportGuardTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        for name, files in FILES.items():
            results = [
                {'name': '/checkout/' + path, 'status': 'passed',
                 'assertionResults': [{'status': 'passed', 'title': title}]}
                for path, title in files.items()
            ]
            if name == 'sql.json':
                baseline = ROOT / 'packages/db/test/fixtures/migration-catalog-pg16.json'
                columns = json.loads(baseline.read_text())['catalog']
                tables = ['tenants'] + [
                    row['name'].removesuffix('.tenant_id') for row in columns
                    if row['kind'] == 'column' and row['name'].endswith('.tenant_id')
                ]
                results[0]['assertionResults'].extend(
                    {'status': 'passed', 'title': f'{table} rejects both directions of cross-tenant SELECT/INSERT/UPDATE/DELETE'}
                    for table in tables
                )
                results[0]['assertionResults'].append({
                    'status': 'passed',
                    'title': 'uses a non-owner, non-bypass role with real PostgreSQL row security active',
                })
            count = sum(len(result['assertionResults']) for result in results)
            self.write(name, {'success': True, 'numTotalTests': count,
                              'numPassedTests': count, 'numFailedTests': 0,
                              'numPendingTests': 0, 'numTodoTests': 0, 'testResults': results})

    def write(self, name, report):
        (self.directory / name).write_text(json.dumps(report))

    def read(self, name):
        return json.loads((self.directory / name).read_text())

    def check(self):
        return subprocess.run(['node', str(CHECK), str(self.directory)], capture_output=True, text=True)

    def test_passes_complete_reports(self):
        self.assertEqual(self.check().returncode, 0)

    def test_rejects_partial_or_duplicate_matrix_even_when_totals_agree(self):
        report = self.read('sql.json')
        result = report['testResults'][0]
        cases = result['assertionResults']
        for name, mutated in {
            'one table only': cases[2:3],
            'no inventory': cases[1:],
            'no tenant root': cases[:1] + cases[2:],
            'no restricted role': cases[:-1],
            'one missing table': cases[:2] + cases[3:],
            'duplicate table': cases + cases[1:2],
            'duplicate replaces a missing table': cases[:2] + cases[1:2] + cases[3:],
            'unexpected table': cases + [dict(cases[1], title='unknown_' + cases[1]['title'])],
        }.items():
            with self.subTest(name=name):
                result['assertionResults'] = mutated
                report['numPassedTests'] = report['numTotalTests'] = len(mutated)
                self.write('sql.json', report)
                self.assertNotEqual(self.check().returncode, 0)

    def test_rejects_missing_and_invalid_reports(self):
        (self.directory / 'sql.json').unlink()
        self.assertNotEqual(self.check().returncode, 0)
        (self.directory / 'sql.json').write_text('{')
        self.assertNotEqual(self.check().returncode, 0)

    def test_rejects_missing_file_skips_and_missing_assertion(self):
        for mutation in ('missing_file', 'skip', 'missing_title', 'empty', 'failed'):
            with self.subTest(mutation=mutation):
                report = self.read('identity.json')
                original = json.loads(json.dumps(report))
                if mutation == 'missing_file':
                    report['testResults'].pop()
                elif mutation == 'skip':
                    report['testResults'][0]['assertionResults'][0]['status'] = 'pending'
                elif mutation == 'missing_title':
                    report['testResults'][0]['assertionResults'][0]['title'] = 'unrelated'
                elif mutation == 'empty':
                    report['testResults'][0]['assertionResults'] = []
                else:
                    report['success'] = False
                self.write('identity.json', report)
                self.assertNotEqual(self.check().returncode, 0)
                self.write('identity.json', original)

    def test_rejects_inconsistent_totals_and_todos(self):
        for field, value in [('success', 'false'), ('numTotalTests', 0), ('numPendingTests', 1), ('numTodoTests', 1), ('numPassedTests', 0)]:
            with self.subTest(field=field):
                report = self.read('sql.json')
                original = dict(report)
                report[field] = value
                self.write('sql.json', report)
                self.assertNotEqual(self.check().returncode, 0)
                self.write('sql.json', original)


if __name__ == '__main__':
    unittest.main()
