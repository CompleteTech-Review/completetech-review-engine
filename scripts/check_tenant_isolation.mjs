import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const matrixSuffix = ' rejects both directions of cross-tenant SELECT/INSERT/UPDATE/DELETE';
const roleCheck = 'uses a non-owner, non-bypass role with real PostgreSQL row security active';

// Mirror the live inventory query in tenant-table-matrix.pg.test.ts. Derive the
// expected names independently of the test result, including the tenant root.
async function checkTableMatrix(assertions) {
  if (!assertions.some(({ title }) => title === roleCheck)) {
    throw new Error('Missing restricted PostgreSQL role check');
  }
  const baseline = new URL(
    '../packages/db/test/fixtures/migration-catalog-pg16.json',
    import.meta.url,
  );
  const { catalog } = JSON.parse(await readFile(baseline, 'utf8'));
  const expected = new Set(['tenants']);
  for (const { kind, name } of catalog) {
    if (kind === 'column' && name.endsWith('.tenant_id')) {
      expected.add(name.slice(0, -'.tenant_id'.length));
    }
  }
  if (expected.size < 2) throw new Error('Missing tenant columns in migration catalog');
  for (const { title } of assertions) {
    if (title.endsWith(matrixSuffix) && !expected.delete(title.slice(0, -matrixSuffix.length))) {
      throw new Error('Unexpected or duplicate tenant table check');
    }
  }
  if (expected.size) throw new Error(`Missing tenant table checks: ${expected.size}`);
}

// Require the relevant assertions as well as a nonempty, fully passing report for
// every selected file. A fixture accidentally disabled by its environment must fail.
const reports = {
  'sql.json': {
    'packages/db/test/tenant-table-matrix.pg.test.ts':
      'requires an explicit fixture for every tenant table and a justified global exception for every other table',
  },
  'cache.json': {
    'packages/github-app/test/token-cache.test.ts': 'isolates a different installation scope',
    'packages/github-app/test/installation-client.test.ts':
      'caches only until the exact 60-second margin and isolates bindings',
  },
  'tool-cache.json': {
    'packages/evidence/test/tool-result-cache.test.ts':
      'keeps concurrent tenant results separate through hits and failed executions',
  },
  'queue.json': {
    'apps/worker/test/task-routing.test.ts':
      'routes producer and worker together, separate from other tenants and unconfigured workers',
    'apps/worker/test/queue-orchestrator.test.ts': [
      'rejects a routed delivery with a different tenant',
      'rejects admission with a different tenant',
      'rejects a retained handoff with a different tenant',
    ],
  },
  'snapshot.json': {
    'packages/core/test/permission-snapshot.test.ts': [
      'returns an empty filter for another tenant',
      'returns an empty filter for another session',
      'returns an empty filter for another user',
      'returns an empty filter for another app namespace',
      'returns an empty filter for another app ID',
    ],
  },
  'identity.json': {
    'apps/api/test/authorization.test.ts': [
      'does not authorize from caller-supplied identity or permission claims',
      'commits a tenant allow before invoking its handler',
      'audits permission denial without side effects',
      'audits cross-tenant request without side effects',
    ],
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
    for (const [path, required] of Object.entries(expected)) {
      const titles = Array.isArray(required) ? required : [required];
      const matches = report.testResults.filter((file) => file.name?.endsWith(`/${path}`));
      if (
        matches.length !== 1 ||
        matches[0].status !== 'passed' ||
        !Array.isArray(matches[0].assertionResults) ||
        matches[0].assertionResults.length === 0 ||
        matches[0].assertionResults.some((test) => test.status !== 'passed') ||
        titles.some(
          (title) =>
            matches[0].assertionResults.filter((test) => test.title === title).length !== 1,
        )
      ) {
        throw new Error(`Missing or incomplete required checks: ${path}`);
      }
      if (name === 'sql.json') await checkTableMatrix(matches[0].assertionResults);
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
