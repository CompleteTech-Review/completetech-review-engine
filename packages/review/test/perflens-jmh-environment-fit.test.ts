import { describe, expect, it } from 'vitest';
import { assessPerfLensJmhEnvironmentFit } from '../src/perflens-jmh-environment-fit.js';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);

const comparison = {
  scope: { tenantId: 'tenant', installationId: 7, repositoryId: 9, headSha: HEAD },
  finding: { id: 'finding', headSha: HEAD, evidenceLevel: 'static_tool' as const },
  reviewId: 'review',
  complete: true,
  selection: { benchmark: 'ParserBench.parse', mode: 'avgt' as const, units: 'ms/op' },
  baseline: {
    revision: BASE,
    results: [
      {
        benchmark: 'ParserBench.parse',
        mode: 'avgt',
        primaryMetric: { score: 2, scoreUnit: 'ms/op' },
      },
    ],
  },
  current: {
    revision: HEAD,
    results: [
      {
        benchmark: 'ParserBench.parse',
        mode: 'avgt',
        primaryMetric: { score: 3, scoreUnit: 'ms/op' },
      },
    ],
  },
  binding: {
    baselineRevision: BASE,
    reviewId: 'review',
    headSha: HEAD,
    findingId: 'finding',
    outcome: 'reproduced' as const,
    source: 'test' as const,
    evidenceRef: 'jmh-ref',
    origin: 'action' as const,
    tier: 1 as const,
    units: 'ms/op',
  },
};

function profile(side: 'base' | 'candidate', revision: string, overrides = {}) {
  return {
    side,
    repositoryId: 9,
    installationId: 7,
    reviewedHeadSha: HEAD,
    revision,
    benchmark: 'ParserBench.parse',
    runtimeId: 'runtime-21-linux-x64',
    harnessId: 'jmh-1.37',
    machineProfileId: 'runner-large-v3',
    ...overrides,
  };
}

function run(
  comparisonOverride = {},
  environments = [profile('base', BASE), profile('candidate', HEAD)],
) {
  return assessPerfLensJmhEnvironmentFit({
    comparison: { ...comparison, ...comparisonOverride },
    environments,
  });
}

describe('PerfLens JMH environment fit projection', () => {
  it('delegates a score comparison when independently bound profiles match', () => {
    const result = run();
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['jmh-ref']);
  });

  it('rejects an environment change in runtime, harness or machine profile', () => {
    for (const key of ['runtimeId', 'harnessId', 'machineProfileId'] as const) {
      const result = run({}, [
        profile('base', BASE),
        profile('candidate', HEAD, { [key]: 'different' }),
      ]);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toMatch(/inconclusive.*profiles differ/i);
    }
  });

  it('reports absent profiles as unknown and preserves the existing evidence level', () => {
    const result = run(
      { finding: { ...comparison.finding, evidenceLevel: 'runtime_verified' } },
      [],
    );
    expect(result.evidenceLevel).toBe('runtime_verified');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toMatch(/unknown.*profile data is incomplete/i);
  });

  it('does not match profiles when base and candidate revisions are reversed', () => {
    const result = run({
      baseline: { ...comparison.baseline, revision: HEAD },
      current: { ...comparison.current, revision: BASE },
    });
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toMatch(/unknown/i);
  });

  it('rejects conflicting duplicate profiles for one bound side', () => {
    expect(() =>
      run({}, [
        profile('base', BASE),
        profile('base', BASE, { runtimeId: 'other-runtime' }),
        profile('candidate', HEAD),
      ]),
    ).toThrow(/conflicting duplicate/i);
  });

  it('treats stale repository, installation and reviewed head profiles as absent', () => {
    for (const override of [
      { repositoryId: 10 },
      { installationId: 8 },
      { reviewedHeadSha: OTHER },
    ]) {
      const result = run({}, [profile('base', BASE, override), profile('candidate', HEAD)]);
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toMatch(/unknown/i);
    }
  });

  it('keeps raw JVM arguments and host details out of results', () => {
    const result = run({
      baseline: {
        ...comparison.baseline,
        results: [{ ...comparison.baseline.results[0], jvmArgs: ['-Xmx2g'], host: 'builder-42' }],
      },
      current: {
        ...comparison.current,
        results: [{ ...comparison.current.results[0], jvmArgs: ['-Xmx4g'], host: 'builder-43' }],
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/Xmx|builder-/);
  });
});
