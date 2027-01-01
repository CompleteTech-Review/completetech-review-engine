import { describe, expect, it } from 'vitest';
import { assessPerfLensK6Thresholds } from '../src/perflens-k6-thresholds.js';

const scope = {
  tenantId: 'tenant-a',
  installationId: 11,
  repositoryId: 22,
  headSha: 'a'.repeat(40),
};
const identity = {
  scenario: 'checkout',
  metric: 'http_req_duration',
  tags: { route: '/checkout', region: 'west' },
  statistic: 'p(95)',
  thresholdId: 'checkout-p95-under-300ms',
};
const finding = {
  id: 'latency-finding',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
  k6: identity,
};
const threshold = { ...identity, outcome: 'failed' as const, sampleCount: 120, minSamples: 100 };
const input = {
  scope,
  summaryScope: scope,
  finding,
  complete: true,
  run: { status: 'completed' as const },
  thresholds: [threshold],
};

describe('PerfLens normalized k6 thresholds', () => {
  it('matches statistic and exact tag scope, then delegates reproduction to assessPerfLensCi', () => {
    const result = assessPerfLensK6Thresholds(input);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['k6-threshold-breach']);

    for (const change of [
      { statistic: 'avg' },
      { tags: { route: '/checkout' } },
      { tags: { route: '/checkout', region: 'east' } },
      { thresholdId: 'different-threshold' },
    ]) {
      const nonmatch = assessPerfLensK6Thresholds({
        ...input,
        thresholds: [{ ...threshold, ...change }],
      });
      expect(nonmatch.evidenceLevel).toBe('static_tool');
      expect(nonmatch.evidenceRefs).toEqual([]);
    }
  });

  it('does not confuse overlapping metric names across scenarios', () => {
    const result = assessPerfLensK6Thresholds({
      ...input,
      thresholds: [{ ...threshold, scenario: 'search' }],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('requires a present sample count that meets the threshold supplied minimum', () => {
    for (const sampleCount of [undefined, 99]) {
      const result = assessPerfLensK6Thresholds({
        ...input,
        thresholds: [{ ...threshold, sampleCount }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('does not infer a breach from an aborted run or failed process exit alone', () => {
    const result = assessPerfLensK6Thresholds({
      ...input,
      run: { status: 'aborted', processExitCode: 1 },
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);

    const exitOnly = assessPerfLensK6Thresholds({
      ...input,
      run: { status: 'completed', processExitCode: 1 },
      thresholds: [],
    });
    expect(exitOnly.evidenceLevel).toBe('static_tool');
    expect(exitOnly.evidenceRefs).toEqual([]);
  });

  it('rejects conflicting outcomes for the same exact threshold identity', () => {
    const result = assessPerfLensK6Thresholds({
      ...input,
      thresholds: [threshold, { ...threshold, outcome: 'passed' }],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('accepts mixed passed and failed thresholds only for the finding exact match', () => {
    const result = assessPerfLensK6Thresholds({
      ...input,
      thresholds: [
        { ...threshold, statistic: 'avg', thresholdId: 'checkout-average', outcome: 'passed' },
        threshold,
      ],
    });
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.card).toMatch(/Matching CI evidence supports this finding/);
  });

  it('rejects stale heads and evidence from another tenant or repository', () => {
    expect(() =>
      assessPerfLensK6Thresholds({
        ...input,
        finding: { ...finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow(/scope mismatch/);
    for (const scopeChange of [{ tenantId: 'tenant-b' }, { repositoryId: 23 }]) {
      expect(() =>
        assessPerfLensK6Thresholds({ ...input, summaryScope: { ...scope, ...scopeChange } }),
      ).toThrow(/scope mismatch/);
    }
  });

  it('keeps empty evidence messaging in the card and summary', () => {
    const result = assessPerfLensK6Thresholds({ ...input, thresholds: [] });
    expect(result.card).toMatch(/No CI evidence is available/);
    expect(result.summary).toBe(result.card);
  });
});
