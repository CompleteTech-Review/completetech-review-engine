import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateSpecTraceShardedCaseCoverage } from '../src/spectrace-sharded-case-coverage.js';

const headSha = 'a'.repeat(40);
const scope = { tenantId: 'tenant-a', installationId: 10, repositoryId: 20, headSha };
const finding = { invariantId: 'invoice-total', headSha, evidenceLevel: 'model_inferred' as const };
const shards = [
  { shardId: 'shard-a', runId: 'run-a', scope, collection: 'complete' as const },
  { shardId: 'shard-b', runId: 'run-b', scope, collection: 'complete' as const },
];
const roster = [
  {
    shardId: 'shard-a',
    caseId: 'a-usd',
    classname: 'InvoiceCases',
    name: 'calculates total [USD]',
    invariantId: finding.invariantId,
  },
  {
    shardId: 'shard-b',
    caseId: 'b-eur',
    classname: 'InvoiceCases',
    name: 'calculates total [EUR]',
    invariantId: finding.invariantId,
  },
];
const provenance = { toolName: 'vitest', toolVersion: '5.1', tier: 1 as const };

function report(cases: readonly { name: string; status?: 'passed' | 'failed' | 'skipped' }[]) {
  const xml = `<testsuite>${cases
    .map(
      ({ name, status }) =>
        `<testcase classname="InvoiceCases" name="${name}">${status === 'failed' ? '<failure/>' : status === 'skipped' ? '<skipped/>' : ''}</testcase>`,
    )
    .join('')}</testsuite>`;
  return normalizeJunit(Buffer.from(xml), provenance, []);
}
function shardReport(
  shardId: string,
  runId: string,
  cases: Parameters<typeof report>[0],
  overrides: Record<string, unknown> = {},
) {
  return { shardId, runId, scope, report: report(cases), ...overrides };
}
function evaluate(
  reports: ReturnType<typeof shardReport>[],
  overrides: Record<string, unknown> = {},
) {
  return evaluateSpecTraceShardedCaseCoverage({
    scope,
    invariantId: finding.invariantId,
    finding,
    shards,
    roster,
    reports,
    complete: true,
    ...overrides,
  });
}

describe('SpecTrace sharded case coverage', () => {
  it('keeps same-class parameter rows bound to their assigned shards independent of report order', () => {
    const reports = [
      shardReport('shard-b', 'run-b', [{ name: 'calculates total [EUR]', status: 'failed' }]),
      shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]' }]),
    ];
    const result = evaluate(reports);
    expect(result.cases.map(({ caseId, status }) => [caseId, status])).toEqual([
      ['a-usd', 'passed'],
      ['b-eur', 'failed'],
    ]);
    expect(result.finding.evidenceLevel).toBe('test_reproduced');
    expect(evaluate([...reports].reverse())).toEqual(result);
  });

  it('does not let a case copied from another shard satisfy its expected case', () => {
    const result = evaluate([
      shardReport('shard-a', 'run-a', [{ name: 'calculates total [EUR]', status: 'failed' }]),
    ]);
    expect(result.cases.find(({ caseId }) => caseId === 'b-eur')?.status).toBe('missing');
    expect(result.finding.evidenceLevel).toBe('model_inferred');
  });

  it('keeps duplicate, skipped and conflicting observations from promoting', () => {
    const duplicate = evaluate([
      shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]', status: 'failed' }]),
      shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]', status: 'failed' }]),
    ]);
    expect(duplicate.cases[0]?.status).toBe('duplicate');
    expect(duplicate.finding.evidenceLevel).toBe('model_inferred');
    const skipped = evaluate([
      shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]', status: 'skipped' }]),
    ]);
    expect(skipped.cases[0]?.status).toBe('skipped');
    const conflict = evaluate([
      shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]', status: 'failed' }]),
      shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]' }]),
    ]);
    expect(conflict.cases[0]?.status).toBe('contradictory');
    expect(conflict.finding.evidenceLevel).toBe('model_inferred');
  });

  it('rejects stale heads and shard run or scope reassignment', () => {
    expect(() =>
      evaluate([], {
        shards: [{ ...shards[0]!, scope: { ...scope, headSha: 'b'.repeat(40) } }, shards[1]],
      }),
    ).toThrow();
    expect(() =>
      evaluate([
        shardReport('shard-a', 'other-run', [{ name: 'calculates total [USD]', status: 'failed' }]),
      ]),
    ).toThrow();
    expect(() =>
      evaluate([
        shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]', status: 'failed' }], {
          scope: { ...scope, headSha: 'b'.repeat(40) },
        }),
      ]),
    ).toThrow();
  });

  it('distinguishes incomplete collection, an empty completed shard and a failing linked case', () => {
    const incomplete = evaluate([], { complete: false });
    expect(incomplete.explanation).toContain('incomplete');
    expect(incomplete.card).toBe('CI evidence snapshot is incomplete.');
    const empty = evaluate([], { roster: [roster[0]], shards: [shards[0]] });
    expect(empty.explanation).toContain('No CI evidence available');
    expect(empty.explanation).toContain('completed shard was empty');
    expect(empty.card).toBe('No CI evidence available.');
    const failed = evaluate(
      [shardReport('shard-a', 'run-a', [{ name: 'calculates total [USD]', status: 'failed' }])],
      { roster: [roster[0]], shards: [shards[0]] },
    );
    expect(failed.finding.evidenceLevel).toBe('test_reproduced');
    expect(failed.explanation).toContain('1/1 cases executed');
    expect(failed.card).toBe('CI evidence available.');
    expect(failed.summary).toBe(failed.card);
  });
});
