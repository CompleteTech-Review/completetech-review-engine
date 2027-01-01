import { describe, expect, it } from 'vitest';
import { assembleApiContractShards } from '../src/api-contract-shard-assembly.js';

const scope = { installationId: 4, repositoryId: 8, headSha: 'a'.repeat(40) };
const inventory = {
  scope,
  findings: [
    { id: 'finding-a', evidenceLevel: 'static_tool' as const },
    { id: 'finding-b', evidenceLevel: 'runtime_verified' as const },
  ],
};
const expected = [
  { runId: 'run-a', shardId: 'shard-1' },
  { runId: 'run-a', shardId: 'shard-2' },
];
type CaseOutcome = 'failed' | 'passed' | 'skipped';
type ReportPart = {
  id: string;
  tool: 'schemathesis' | 'pact' | 'newman';
  cases: { id: string; outcome: CaseOutcome }[];
};
const shard = (shardId: string, reports: ReportPart[], runId = 'run-a') => ({
  scope,
  runId,
  shardId,
  reports,
});
const part = (
  id: string,
  tool: 'schemathesis' | 'pact' | 'newman',
  cases: { id: string; outcome: CaseOutcome }[],
) => ({
  id,
  tool,
  cases,
});
const association = (reportId: string, caseId: string, findingId: string) => ({
  scope,
  reportId,
  caseId,
  findingId,
});
const base = {
  scope,
  inventory,
  expected,
  shards: [
    shard('shard-1', [
      part('contract-report', 'schemathesis', [{ id: 'healthy', outcome: 'passed' }]),
    ]),
    shard('shard-2', [
      part('contract-report', 'schemathesis', [{ id: 'broken', outcome: 'failed' }]),
    ]),
  ],
  associations: [association('contract-report', 'broken', 'finding-a')],
};

describe('API contract shard assembly', () => {
  it('combines complementary case parts while retaining logical report and tool identity', () => {
    const assembled = assembleApiContractShards(base);
    expect(assembled.complete).toBe(true);
    if (!assembled.complete) throw new Error('Expected complete roster');
    expect(assembled.result.findings).toEqual([
      {
        id: 'finding-a',
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence is available for this finding.',
      },
      {
        id: 'finding-b',
        evidenceLevel: 'runtime_verified',
        card: 'No matching CI evidence for this finding.',
      },
    ]);
    expect(assembled.result.summary).toContain(
      'CI evidence matches at least one supplied finding.',
    );
  });

  it('reports a missing final shard as incomplete without binding a partial snapshot', () => {
    const result = assembleApiContractShards({ ...base, shards: base.shards.slice(0, 1) });
    expect(result).toEqual({ complete: false, missing: [expected[1]] });
  });

  it('accepts exact shard redelivery and rejects changed redelivery', () => {
    expect(
      assembleApiContractShards({ ...base, shards: [...base.shards, base.shards[0]!] }).complete,
    ).toBe(true);
    const changed = shard('shard-1', [part('contract-report', 'schemathesis', [])]);
    expect(() =>
      assembleApiContractShards({ ...base, shards: [base.shards[0]!, changed, base.shards[1]!] }),
    ).toThrow('Conflicting shard redelivery');
  });

  it('rejects duplicate ownership across shards, distinguishing conflicting outcomes', () => {
    const same = part('contract-report', 'schemathesis', [{ id: 'broken', outcome: 'failed' }]);
    expect(() =>
      assembleApiContractShards({
        ...base,
        shards: [shard('shard-1', [same]), shard('shard-2', [same])],
      }),
    ).toThrow('Duplicate case ownership across shards');
    const conflict = part('contract-report', 'schemathesis', [{ id: 'broken', outcome: 'passed' }]);
    expect(() =>
      assembleApiContractShards({
        ...base,
        shards: [shard('shard-1', [same]), shard('shard-2', [conflict])],
      }),
    ).toThrow('Conflicting case outcomes across shards');
  });

  it('rejects wrong runs, unexpected shards, stale shard scopes and changed tool identity', () => {
    for (const invalid of [
      shard('shard-1', [], 'other-run'),
      shard('surprise', []),
      { ...shard('shard-1', []), scope: { ...scope, repositoryId: 9 } },
      { ...shard('shard-1', []), scope: { ...scope, installationId: 9 } },
      { ...shard('shard-1', []), scope: { ...scope, headSha: 'b'.repeat(40) } },
    ]) {
      expect(() =>
        assembleApiContractShards({ ...base, shards: [invalid, base.shards[1]!] }),
      ).toThrow();
    }
    expect(() =>
      assembleApiContractShards({
        ...base,
        shards: [
          shard('shard-1', [part('contract-report', 'schemathesis', [])]),
          shard('shard-2', [part('contract-report', 'pact', [])]),
        ],
      }),
    ).toThrow('Conflicting report tool identity');
  });

  it('keeps same case names independent across reports and joins only supplied associations', () => {
    const result = assembleApiContractShards({
      ...base,
      shards: [
        shard('shard-1', [
          part('report-a', 'schemathesis', [{ id: 'same-name', outcome: 'failed' }]),
          part('report-b', 'pact', [{ id: 'same-name', outcome: 'failed' }]),
        ]),
        shard('shard-2', []),
      ],
      associations: [association('report-b', 'same-name', 'finding-a')],
    });
    expect(result.complete && result.result.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('preserves the binder absence wording and rejects stale scope and aggregate case overflow', () => {
    const empty = assembleApiContractShards({
      ...base,
      shards: [shard('shard-1', []), shard('shard-2', [])],
      associations: [],
    });
    expect(empty.complete && empty.result.summary).toBe(
      'No CI evidence is available for this head.',
    );
    expect(() =>
      assembleApiContractShards({
        ...base,
        associations: [
          {
            ...association('contract-report', 'broken', 'finding-a'),
            scope: { ...scope, headSha: 'b'.repeat(40) },
          },
        ],
      }),
    ).toThrow();
    const cases = Array.from({ length: 1001 }, (_, index) => ({
      id: `case-${index}`,
      outcome: 'passed' as const,
    }));
    expect(() =>
      assembleApiContractShards({
        ...base,
        shards: [
          shard('shard-1', [part('large-a', 'newman', cases)]),
          shard('shard-2', [part('large-b', 'newman', cases)]),
        ],
        associations: [],
      }),
    ).toThrow('Snapshot exceeds 2000 total cases');
  });
});
