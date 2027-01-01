import { describe, expect, it } from 'vitest';
import { assessScaleArchitectProxyOutcomes as assess } from '../src/scale-proxy-outcomes.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const runId = 'run-1';
const run = (extra: Record<string, unknown> = {}) => ({
  ...scope,
  runId,
  completed: true,
  source: 'test',
  ...extra,
});
const observation = (extra: Record<string, unknown> = {}) => ({
  runId,
  workloadCaseId: 'checkout-spike',
  assertionId: 'availability-under-latency',
  outcome: 'failed',
  evidenceRef: 'experiment-1',
  ...extra,
});
const verification = (extra: Record<string, unknown> = {}) => ({
  runId,
  workloadCaseId: 'checkout-spike',
  assertionId: 'availability-under-latency',
  findingId: finding.id,
  outcomeVerified: true,
  sourceVerified: true,
  ...extra,
});
const assessInput = (
  observations: unknown[],
  verifications: unknown[],
  runs = [run()],
  complete = true,
) => assess({ scope, finding, observations, verifications, runs, complete });

describe('ScaleArchitect Toxiproxy outcomes', () => {
  it('promotes a matching failed assertion only with trusted completed run and explicit verification', () => {
    expect(assessInput([observation()], [verification()])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['experiment-1'],
    });
    expect(
      assessInput([observation()], [verification()], [run({ source: 'runtime' })]),
    ).toMatchObject({ evidenceLevel: 'runtime_verified', evidenceRefs: ['experiment-1'] });
  });

  it('does not associate a different workload case in the same run', () => {
    const result = assessInput([observation({ workloadCaseId: 'search-burst' })], [verification()]);
    expect(result).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
    expect(result.card).toContain('none reproduces');
  });

  it('does not promote without completed trusted run or explicit outcome and source verification', () => {
    for (const [runs, links] of [
      [[run({ completed: false })], [verification()]],
      [[run()], [verification({ outcomeVerified: false })]],
      [[run()], [verification({ sourceVerified: false })]],
      [[], [verification()]],
    ] as const) {
      const result = assessInput([observation()], [...links], [...runs]);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('rejects stale review heads and makes incomplete snapshots uncertain', () => {
    expect(() =>
      assessInput([observation()], [verification()], [run({ headSha: 'b'.repeat(40) })]),
    ).toThrow();
    const partial = assessInput([observation()], [], [run()], false);
    expect(partial.evidenceLevel).toBe('model_inferred');
    expect(partial.card).toContain('incomplete');
    expect(partial.summary).toBe(partial.card);
  });

  it('does not let passed assertions reproduce a finding', () => {
    const result = assessInput([observation({ outcome: 'passed' })], [verification()]);
    expect(result).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
  });

  it('rejects raw connection details and unknown fields', () => {
    expect(() =>
      assessInput([observation({ host: 'proxy.internal' })], [verification()]),
    ).toThrow();
    expect(() =>
      assessInput([observation({ proxyUrl: 'http://user:pass@proxy' })], [verification()]),
    ).toThrow();
  });
});
