import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

// Use a native Node module hook because @ctr/db's compiled dependencies are
// externalized by Vitest. Only pg transport is replaced; this imports the real
// source factory/store/executor and uses the real native pipeline worker.
const probe = String.raw`
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { Worker } from 'node:worker_threads';
import { setImmediate as nextTurn } from 'node:timers/promises';

const state = { queries: [], releases: [] };
globalThis[Symbol.for('ctr-owned-cancellation-transport')] = state;
const fakeTransport = String.raw\`
import { EventEmitter } from 'node:events';
const state = globalThis[Symbol.for('ctr-owned-cancellation-transport')];
class Client extends EventEmitter {
  async query(sql) {
    state.queries.push(sql);
    if (sql.includes('WITH protected AS')) return { rows: [{safe:true}], rowCount:1, command:'SELECT', fields:[] };
    if (sql.includes('SELECT r.repository_id,p.github_pr_number AS pull_number')) return { rows: [{
      repository_id:'00000000-0000-4000-8000-000000000003', pull_number:1, capture_installation_id:null
    }], rowCount:1, command:'SELECT', fields:[] };
    if (sql.includes('FROM review_runs r JOIN commit_snapshots')) return { rows: [{
      id:'00000000-0000-4000-8000-000000000002', status:'admitted', decision:null,
      head_sha:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', repository:'fixture/repo',
      pull_request_number:1, repository_id:'00000000-0000-4000-8000-000000000003',
      capture_installation_id:null, repository_config_snapshot_id:null, files:[{path:'safe.txt',content:'owned snapshot'}]
    }], rowCount:1, command:'SELECT', fields:[] };
    if (sql.startsWith('SELECT * FROM review_execution_evidence')) return {rows:[],rowCount:0,command:'SELECT',fields:[]};
    return {rows:[],rowCount:1,command:sql === 'COMMIT' ? 'COMMIT' : 'UPDATE',fields:[]};
  }
  release(discard) { state.releases.push(discard); }
}
export class Pool extends EventEmitter {
  async connect() { return new Client(); }
  async end() {}
}
export default {Pool};
\`;
const transportUrl = 'data:text/javascript,' + encodeURIComponent(fakeTransport);
registerHooks({resolve(specifier,context,next) {
  return specifier === 'pg' ? {url:transportUrl,shortCircuit:true} : next(specifier,context);
}});
const { openTenantDatabase, TenantDatabaseError } = await import(process.env.CTR_TEST_FACTORY_SOURCE);
const { createMockReviewExecutor, readMockWorkerConfiguration } = await import(process.env.CTR_TEST_EXECUTOR_SOURCE);
const { prepareReview } = await import(process.env.CTR_TEST_ACTIVITIES_SOURCE);
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise,resolve};
}
async function until(condition,message) {
  const deadline = Date.now()+2000;
  while (!condition()) {
    assert.ok(Date.now()<deadline,message);
    await nextTurn();
  }
}
const mode = process.argv[1];
const configuration = readMockWorkerConfiguration({CTR_REVIEW_EXECUTION_MODE:'mock',
  CTR_MOCK_TENANT_ID:'00000000-0000-4000-8000-000000000001',
  CTR_MOCK_TENANT_DATABASE_URL:'postgres://owned:fixture@127.0.0.1/owned'});
const prepared = await prepareReview({tenantId:configuration.tenantId,
  persistedRunId:'00000000-0000-4000-8000-000000000002', repository:'fixture/repo',
  pullRequestNumber:1, headSha:'a'.repeat(40)});
const checked = openTenantDatabase({connectionString:configuration.connectionString,transactionTimeoutMs:3000});
const controller = new AbortController();
let fail;
const failed = new Promise((_resolve,reject) => {fail=reject;});
const database = mode === 'cancel' ? checked : {
  transaction: (tenant,operation,signal) => Promise.race([checked.transaction(tenant,operation,signal),failed]),
  close: () => checked.close(),
};
const gate = deferred();
const original = Worker.prototype.terminate;
let terminationStarted = false;
let terminationFinished = false;
Worker.prototype.terminate = async function() {
  terminationStarted = true;
  await gate.promise;
  const code = await original.call(this);
  terminationFinished = true;
  return code;
};
let settled = false;
const injected = new Error('owned generic database failure');
const execution = createMockReviewExecutor(configuration,database).execute(prepared,
  mode === 'cancel' ? controller.signal : undefined).then(
    value => {settled=true;return {value};}, error => {settled=true;return {error};});
try {
  await until(() => state.queries.some(sql => sql.includes('status=$1,started_at=clock_timestamp()')),
    'actual factory must admit the stage through the fake transport');
  const identityIndex = state.queries.findIndex(sql => sql.includes('SELECT r.repository_id,p.github_pr_number AS pull_number'));
  const mutexIndex = state.queries.findIndex(sql => sql.includes('pg_advisory_xact_lock'));
  const runIndex = state.queries.findIndex(sql => sql.includes('FROM review_runs r JOIN commit_snapshots'));
  assert.ok(identityIndex >= 0 && identityIndex < mutexIndex && mutexIndex < runIndex,
    'execution must take the shared PR mutex before locking the run');
  await nextTurn();
  if (mode === 'cancel') controller.abort();
  else fail(injected);
  await until(() => terminationStarted,'owned native termination must begin');
  await nextTurn();
  assert.deepEqual(state.releases,[true]);
  assert.equal(terminationFinished,false);
  assert.equal(settled,false,'executor must not settle while owned termination is held');
} finally {
  gate.resolve();
  await execution;
  await database.close();
  Worker.prototype.terminate = original;
}
const outcome = await execution;
assert.equal(outcome.value,undefined);
if (mode === 'cancel') {
  assert.ok(outcome.error instanceof TenantDatabaseError);
  assert.equal(outcome.error.reason,'unavailable');
} else assert.equal(outcome.error,injected);
assert.equal(terminationFinished,true);
assert.equal(state.queries.some(sql => sql.startsWith('INSERT INTO review_execution_evidence')),false);
process.stdout.write(JSON.stringify({mode,transport:'fake-pg-only',factory:'actual-source',
  worker:'native',terminationDrained:true,noCompletion:true})+'\n');
`;

// Nested source strings use escaped delimiters only for the outer TypeScript raw
// template; turn them into actual JavaScript template delimiters for node --eval.
const executableProbe = probe.replaceAll('\\`', '`');

async function runProbe(mode: 'cancel' | 'database-failure') {
  return promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', executableProbe, '--', mode],
    {
      env: {
        ...process.env,
        CTR_TEST_FACTORY_SOURCE: new URL(
          '../../../packages/db/src/tenant-database.ts',
          import.meta.url,
        ).href,
        CTR_TEST_EXECUTOR_SOURCE: new URL('../src/mock-execution.ts', import.meta.url).href,
        CTR_TEST_ACTIVITIES_SOURCE: new URL('../src/activities.ts', import.meta.url).href,
      },
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      timeout: 10000,
      maxBuffer: 64000,
    },
  );
}

describe('actual tenant factory race composed with actual owned mock stage', () => {
  it('drains native worker termination before releasing transaction cancellation', async () => {
    const result = await runProbe('cancel');
    expect(JSON.parse(result.stdout)).toMatchObject({
      mode: 'cancel',
      transport: 'fake-pg-only',
      factory: 'actual-source',
      worker: 'native',
      terminationDrained: true,
      noCompletion: true,
    });
    expect(result.stderr).toBe('');
  }, 15000);

  it('aborts and drains the stage after an injected outer database failure without caller cancellation', async () => {
    // This case adds an explicit failure race around the actual factory; the
    // signal-cancellation case above uses the unmodified factory directly.
    const result = await runProbe('database-failure');
    expect(JSON.parse(result.stdout)).toMatchObject({
      mode: 'database-failure',
      terminationDrained: true,
      noCompletion: true,
    });
    expect(result.stderr).toBe('');
  }, 15000);
});
