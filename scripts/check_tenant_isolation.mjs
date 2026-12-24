import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

// Require the relevant assertions as well as a nonempty, fully passing report for
// every selected file. A fixture accidentally disabled by its environment must fail.
const reports = {
  'sql.json': {
    'packages/db/test/tenant-table-matrix.pg.test.ts':
      'rejects both directions of cross-tenant SELECT/INSERT/UPDATE/DELETE',
  },
  'cache.json': {
    'packages/github-app/test/token-cache.test.ts': 'isolates a different installation scope',
    'packages/github-app/test/installation-client.test.ts':
      'caches only until the exact 60-second margin and isolates bindings',
  },
  'queue.json': {
    'apps/worker/test/task-routing.test.ts':
      'routes producer and worker together, separate from other tenants and unconfigured workers',
  },
  'identity.json': {
    'apps/api/test/identity-service.test.ts':
      'denies a cross-tenant target and audits in the verified tenant',
    'apps/api/test/identity-integration.test.ts':
      'joins actual protocol, restricted stores and API lifecycle without trusting tenant claims',
  },
  'privacy.json': {
    'packages/observability/test/privacy.test.ts':
      'retains only fixed attribute categories and booleans',
  },
};

async function main() {
  if (process.argv.length !== 3) throw new Error('Expected one report directory');
  for (const [name, expected] of Object.entries(reports)) {
    const report = JSON.parse(await readFile(join(process.argv[2], name), 'utf8'));
    if (
      report.success !== true ||
      !Array.isArray(report.testResults) ||
      report.testResults.length !== Object.keys(expected).length ||
      !Number.isInteger(report.numTotalTests) ||
      report.numTotalTests < 1 ||
      report.numPassedTests !== report.numTotalTests ||
      report.numFailedTests !== 0 ||
      report.numPendingTests !== 0 ||
      (report.numTodoTests ?? 0) !== 0
    ) {
      throw new Error(`Invalid or incomplete report: ${name}`);
    }
    let count = 0;
    for (const [path, title] of Object.entries(expected)) {
      const matches = report.testResults.filter((file) => file.name?.endsWith(`/${path}`));
      if (
        matches.length !== 1 ||
        matches[0].status !== 'passed' ||
        !Array.isArray(matches[0].assertionResults) ||
        matches[0].assertionResults.length === 0 ||
        matches[0].assertionResults.some((test) => test.status !== 'passed') ||
        !matches[0].assertionResults.some((test) => test.title?.includes(title))
      ) {
        throw new Error(`Missing or incomplete required checks: ${path}`);
      }
      count += matches[0].assertionResults.length;
    }
    if (count !== report.numTotalTests) throw new Error(`Inconsistent assertion count: ${name}`);
  }
  console.log('Tenant isolation reports contain all required passing checks.');
}

main().catch((error) => {
  console.error(`Tenant isolation report check failed: ${error.message}`);
  process.exitCode = 1;
});
