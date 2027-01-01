import { describe, expect, it } from 'vitest';
import * as publicApi from '../src/index.js';
import { assessJmhParameterMatrixCoverage } from '../src/jmh-parameter-matrix-coverage.js';

const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const STALE_SHA = 'c'.repeat(40);

const scope = {
  tenantId: 'tenant-1',
  installationId: 1,
  repositoryId: 2,
  headSha: HEAD_SHA,
};

const finding = {
  id: 'finding-1',
  headSha: HEAD_SHA,
  evidenceLevel: 'static_tool' as const,
};

const selSmall = {
  benchmark: 'com.example.ParserBench.parse',
  mode: 'avgt' as const,
  params: { codec: 'json', size: '64' },
  units: 'ms/op',
};

const selLarge = {
  benchmark: 'com.example.ParserBench.parse',
  mode: 'avgt' as const,
  params: { codec: 'json', size: '1024' },
  units: 'ms/op',
};

const selThrpt = {
  benchmark: 'com.example.ParserBench.parse',
  mode: 'thrpt' as const,
  params: { codec: 'json', size: '64' },
  units: 'ops/s',
};

const selSample = {
  benchmark: 'com.example.ParserBench.parse',
  mode: 'sample' as const,
  params: { codec: 'json', size: '64' },
  units: 'ms/op',
};

function makeBinding(
  overrides: Partial<{
    baselineRevision: string;
    reviewId: string;
    headSha: string;
    findingId: string;
    outcome: 'reproduced' | 'passed' | 'inconclusive';
    source: 'test' | 'runtime';
    evidenceRef: string;
    origin: 'action' | 'alert' | 'check-run';
    tier: 1 | 2;
    units: string;
  }> = {},
) {
  return {
    baselineRevision: BASE_SHA,
    reviewId: 'review-1',
    headSha: HEAD_SHA,
    findingId: finding.id,
    outcome: 'reproduced' as const,
    source: 'test' as const,
    evidenceRef: 'jmh-evidence-1',
    origin: 'action' as const,
    tier: 1 as const,
    units: 'ms/op',
    ...overrides,
  };
}

function jmhRow(overrides: Record<string, unknown> = {}) {
  return {
    benchmark: selSmall.benchmark,
    mode: selSmall.mode,
    params: { ...selSmall.params },
    primaryMetric: {
      score: 10.0,
      scoreUnit: 'ms/op',
    },
    ...overrides,
  };
}

function makeInput(overrides: Record<string, unknown> = {}) {
  return {
    scope,
    finding,
    reviewId: 'review-1',
    complete: true,
    expectedSelections: [selSmall, selLarge],
    baseline: {
      revision: BASE_SHA,
      results: [
        jmhRow({
          params: { codec: 'json', size: '64' },
          primaryMetric: { score: 1.0, scoreUnit: 'ms/op' },
        }),
        jmhRow({
          params: { codec: 'json', size: '1024' },
          primaryMetric: { score: 10.0, scoreUnit: 'ms/op' },
        }),
      ],
    },
    current: {
      revision: HEAD_SHA,
      results: [
        jmhRow({
          params: { codec: 'json', size: '64' },
          primaryMetric: { score: 1.5, scoreUnit: 'ms/op' },
        }),
        jmhRow({
          params: { codec: 'json', size: '1024' },
          primaryMetric: { score: 15.0, scoreUnit: 'ms/op' },
        }),
      ],
    },
    attestations: [
      { selection: selSmall, binding: makeBinding({ evidenceRef: 'jmh-small' }) },
      { selection: selLarge, binding: makeBinding({ evidenceRef: 'jmh-large' }) },
    ],
    ...overrides,
  };
}

describe('JMH parameter matrix coverage', () => {
  it('stays internal and is not exported from @ctr/review', () => {
    expect('assessJmhParameterMatrixCoverage' in publicApi).toBe(false);
  });

  it('reports complete coverage and delegates matched pairs with original attestations', () => {
    const input = makeInput();
    const before = structuredClone(input);

    const result = assessJmhParameterMatrixCoverage(input);

    expect(result.complete).toBe(true);
    expect(result.expectedCount).toBe(2);
    expect(result.observedBothCount).toBe(2);
    expect(result.baselineOnlyCount).toBe(0);
    expect(result.headOnlyCount).toBe(0);
    expect(result.neitherCount).toBe(0);
    expect(result.missingPairCount).toBe(0);
    expect(result.unitMismatchCount).toBe(0);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]?.status).toBe('both');
    expect(result.entries[0]?.comparison?.evidenceLevel).toBe('test_reproduced');
    expect(result.entries[0]?.comparison?.evidenceRefs).toEqual(['jmh-small']);
    expect(result.entries[1]?.status).toBe('both');
    expect(result.entries[1]?.comparison?.evidenceLevel).toBe('test_reproduced');
    expect(result.entries[1]?.comparison?.evidenceRefs).toEqual(['jmh-large']);
    expect(result.summary).toMatch(/2\/2 pairs observed on both sides/);
    expect(input).toEqual(before);
  });

  it('reports partial matrix with both, baseline_only, head_only, and neither without reusing sibling attestations', () => {
    const selBaselineOnly = {
      benchmark: 'com.example.ParserBench.parse',
      mode: 'avgt' as const,
      params: { codec: 'json', size: '256' },
      units: 'ms/op',
    };
    const selHeadOnly = {
      benchmark: 'com.example.ParserBench.parse',
      mode: 'avgt' as const,
      params: { codec: 'json', size: '512' },
      units: 'ms/op',
    };
    const selNeither = {
      benchmark: 'com.example.ParserBench.parse',
      mode: 'avgt' as const,
      params: { codec: 'json', size: '2048' },
      units: 'ms/op',
    };

    const result = assessJmhParameterMatrixCoverage(
      makeInput({
        expectedSelections: [selSmall, selBaselineOnly, selHeadOnly, selNeither],
        baseline: {
          revision: BASE_SHA,
          results: [
            jmhRow({ params: { codec: 'json', size: '64' } }),
            jmhRow({ params: { codec: 'json', size: '256' } }),
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [
            jmhRow({ params: { codec: 'json', size: '64' } }),
            jmhRow({ params: { codec: 'json', size: '512' } }),
          ],
        },
        // Only the small selection is attested; siblings must never inherit it.
        attestations: [
          { selection: selSmall, binding: makeBinding({ evidenceRef: 'jmh-small-only' }) },
        ],
      }),
    );

    expect(result.complete).toBe(false);
    expect(result.expectedCount).toBe(4);
    expect(result.observedBothCount).toBe(1);
    expect(result.baselineOnlyCount).toBe(1);
    expect(result.headOnlyCount).toBe(1);
    expect(result.neitherCount).toBe(1);
    expect(result.missingPairCount).toBe(3);

    expect(result.entries[0]?.status).toBe('both');
    expect(result.entries[0]?.attested).toBe(true);
    expect(result.entries[0]?.comparison?.evidenceLevel).toBe('test_reproduced');
    expect(result.entries[0]?.comparison?.evidenceRefs).toEqual(['jmh-small-only']);

    expect(result.entries[1]?.status).toBe('baseline_only');
    expect(result.entries[1]?.attested).toBe(false);
    expect(result.entries[1]?.comparison).toBeNull();

    expect(result.entries[2]?.status).toBe('head_only');
    expect(result.entries[2]?.attested).toBe(false);
    expect(result.entries[2]?.comparison).toBeNull();

    expect(result.entries[3]?.status).toBe('neither');
    expect(result.entries[3]?.attested).toBe(false);
    expect(result.entries[3]?.comparison).toBeNull();

    expect(result.summary).toMatch(/incomplete/i);
    expect(result.summary).toMatch(/1\/4 pairs observed on both sides/);
  });

  it('matches reordered parameter keys canonically across roster, reports, and attestations', () => {
    const result = assessJmhParameterMatrixCoverage(
      makeInput({
        expectedSelections: [
          {
            benchmark: selSmall.benchmark,
            mode: 'avgt',
            params: { size: '64', codec: 'json' },
            units: 'ms/op',
          },
        ],
        baseline: {
          revision: BASE_SHA,
          results: [jmhRow({ params: { codec: 'json', size: '64' } })],
        },
        current: {
          revision: HEAD_SHA,
          results: [jmhRow({ params: { size: '64', codec: 'json' } })],
        },
        attestations: [
          {
            selection: {
              benchmark: selSmall.benchmark,
              mode: 'avgt',
              params: { codec: 'json', size: '64' },
              units: 'ms/op',
            },
            binding: makeBinding({ evidenceRef: 'jmh-reordered' }),
          },
        ],
      }),
    );

    expect(result.complete).toBe(true);
    expect(result.observedBothCount).toBe(1);
    expect(result.entries[0]?.selection.params).toEqual({ codec: 'json', size: '64' });
    expect(result.entries[0]?.comparison?.evidenceLevel).toBe('test_reproduced');
    expect(result.entries[0]?.comparison?.evidenceRefs).toEqual(['jmh-reordered']);
  });

  it('treats omitted params and empty params as equivalent', () => {
    const emptySelection = {
      benchmark: 'com.example.ParserBench.empty',
      mode: 'thrpt' as const,
      units: 'ops/s',
    };

    const result = assessJmhParameterMatrixCoverage(
      makeInput({
        expectedSelections: [emptySelection],
        baseline: {
          revision: BASE_SHA,
          results: [
            {
              benchmark: emptySelection.benchmark,
              mode: 'thrpt',
              primaryMetric: { score: 500, scoreUnit: 'ops/s' },
            },
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [
            {
              benchmark: emptySelection.benchmark,
              mode: 'thrpt',
              params: {},
              primaryMetric: { score: 420, scoreUnit: 'ops/s' },
            },
          ],
        },
        attestations: [
          {
            selection: { ...emptySelection, params: {} },
            binding: makeBinding({ evidenceRef: 'jmh-empty', units: 'ops/s' }),
          },
        ],
      }),
    );

    expect(result.complete).toBe(true);
    expect(result.observedBothCount).toBe(1);
    expect(result.entries[0]?.selection.params).toEqual({});
    expect(result.entries[0]?.comparison?.evidenceLevel).toBe('test_reproduced');
  });

  it('distinguishes sample and throughput modes even with identical benchmark and params', () => {
    const result = assessJmhParameterMatrixCoverage(
      makeInput({
        expectedSelections: [selSample, selThrpt],
        baseline: {
          revision: BASE_SHA,
          results: [
            jmhRow({ mode: 'sample', primaryMetric: { score: 2.0, scoreUnit: 'ms/op' } }),
            jmhRow({ mode: 'thrpt', primaryMetric: { score: 100.0, scoreUnit: 'ops/s' } }),
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [jmhRow({ mode: 'sample', primaryMetric: { score: 3.0, scoreUnit: 'ms/op' } })],
        },
        attestations: [
          {
            selection: selSample,
            binding: makeBinding({ evidenceRef: 'jmh-sample', units: 'ms/op' }),
          },
        ],
      }),
    );

    expect(result.complete).toBe(false);
    expect(result.observedBothCount).toBe(1);
    expect(result.baselineOnlyCount).toBe(1);
    expect(result.entries[0]?.selection.mode).toBe('sample');
    expect(result.entries[0]?.status).toBe('both');
    expect(result.entries[0]?.comparison?.evidenceRefs).toEqual(['jmh-sample']);
    expect(result.entries[1]?.selection.mode).toBe('thrpt');
    expect(result.entries[1]?.status).toBe('baseline_only');
    expect(result.entries[1]?.comparison).toBeNull();
  });

  it('handles changed units without promoting or matching mismatched score units', () => {
    const result = assessJmhParameterMatrixCoverage(
      makeInput({
        expectedSelections: [selSmall],
        baseline: {
          revision: BASE_SHA,
          results: [jmhRow({ primaryMetric: { score: 10.0, scoreUnit: 'ms/op' } })],
        },
        current: {
          revision: HEAD_SHA,
          results: [jmhRow({ primaryMetric: { score: 15000.0, scoreUnit: 'us/op' } })],
        },
        attestations: [
          {
            selection: selSmall,
            binding: makeBinding({ evidenceRef: 'jmh-unit-change', units: 'ms/op' }),
          },
        ],
      }),
    );

    expect(result.complete).toBe(false);
    expect(result.observedBothCount).toBe(0);
    expect(result.baselineOnlyCount).toBe(1);
    expect(result.unitMismatchCount).toBe(1);
    expect(result.entries[0]?.status).toBe('baseline_only');
    expect(result.entries[0]?.unitMismatch).toBe(true);
    expect(result.entries[0]?.comparison).toBeNull();
    expect(result.summary).toMatch(/Unit mismatches: 1/);
  });

  it('does not promote evidence for a stale baseline revision', () => {
    const result = assessJmhParameterMatrixCoverage(
      makeInput({
        expectedSelections: [selSmall],
        baseline: {
          revision: STALE_SHA,
          results: [jmhRow({ primaryMetric: { score: 10.0, scoreUnit: 'ms/op' } })],
        },
        current: {
          revision: HEAD_SHA,
          results: [jmhRow({ primaryMetric: { score: 15.0, scoreUnit: 'ms/op' } })],
        },
        attestations: [
          {
            selection: selSmall,
            binding: makeBinding({ baselineRevision: BASE_SHA, evidenceRef: 'jmh-stale' }),
          },
        ],
      }),
    );

    expect(result.complete).toBe(true);
    expect(result.observedBothCount).toBe(1);
    expect(result.entries[0]?.status).toBe('both');
    expect(result.entries[0]?.comparison?.evidenceLevel).toBe('static_tool');
    expect(result.entries[0]?.comparison?.evidenceRefs).toEqual([]);
    expect(result.entries[0]?.comparison?.card).toMatch(/none reproduces this finding/);
  });

  it('rejects duplicate expected selections including reordered keys and omitted vs empty params', () => {
    expect(() =>
      assessJmhParameterMatrixCoverage(
        makeInput({
          expectedSelections: [
            { benchmark: 'B', mode: 'avgt', params: { a: '1', b: '2' }, units: 'ms/op' },
            { benchmark: 'B', mode: 'avgt', params: { b: '2', a: '1' }, units: 'ms/op' },
          ],
        }),
      ),
    ).toThrow(/duplicate expected selection/i);

    expect(() =>
      assessJmhParameterMatrixCoverage(
        makeInput({
          expectedSelections: [
            { benchmark: 'B', mode: 'thrpt', units: 'ops/s' },
            { benchmark: 'B', mode: 'thrpt', params: {}, units: 'ops/s' },
          ],
        }),
      ),
    ).toThrow(/duplicate expected selection/i);
  });

  it('rejects duplicate attestations and duplicate report samples', () => {
    expect(() =>
      assessJmhParameterMatrixCoverage(
        makeInput({
          attestations: [
            { selection: selSmall, binding: makeBinding({ evidenceRef: 'one' }) },
            {
              selection: { ...selSmall, params: { size: '64', codec: 'json' } },
              binding: makeBinding({ evidenceRef: 'two' }),
            },
          ],
        }),
      ),
    ).toThrow(/duplicate attestation/i);

    expect(() =>
      assessJmhParameterMatrixCoverage(
        makeInput({
          baseline: {
            revision: BASE_SHA,
            results: [
              jmhRow({ params: { codec: 'json', size: '64' } }),
              jmhRow({ params: { size: '64', codec: 'json' } }),
            ],
          },
        }),
      ),
    ).toThrow(/duplicate sample/i);
  });

  it('rejects scope mismatch when finding headSha differs from scope headSha', () => {
    expect(() =>
      assessJmhParameterMatrixCoverage(
        makeInput({
          finding: { ...finding, headSha: STALE_SHA },
        }),
      ),
    ).toThrow(/scope mismatch/i);
  });

  it('excludes raw profiler data and environment metadata from output', () => {
    const result = assessJmhParameterMatrixCoverage(
      makeInput({
        expectedSelections: [selSmall],
        baseline: {
          revision: BASE_SHA,
          results: [
            jmhRow({
              primaryMetric: {
                score: 10,
                scoreUnit: 'ms/op',
                rawData: [[9.9, 10.1]],
                scorePercentiles: { '99.0': 12.0 },
              },
              secondaryMetrics: { 'gc.alloc.rate': { score: 123.4, scoreUnit: 'MB/sec' } },
              jvm: '/opt/jdk-21/bin/java',
              jvmArgs: ['-Xmx2g'],
              jdkVersion: '21.0.5',
            }),
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [
            jmhRow({
              primaryMetric: {
                score: 15,
                scoreUnit: 'ms/op',
                rawData: [[14.5, 15.5]],
                scorePercentiles: { '99.0': 18.0 },
              },
              secondaryMetrics: { 'gc.alloc.rate': { score: 456.7, scoreUnit: 'MB/sec' } },
              jvm: '/opt/jdk-21/bin/java',
              jvmArgs: ['-Xmx2g'],
              jdkVersion: '21.0.5',
            }),
          ],
        },
        attestations: [{ selection: selSmall, binding: makeBinding({ evidenceRef: 'jmh-clean' }) }],
      }),
    );

    const serialized = JSON.stringify(result);
    for (const leaked of [
      'rawData',
      'scorePercentiles',
      'secondaryMetrics',
      'gc.alloc.rate',
      '/opt/jdk-21',
      'jvmArgs',
      'jdkVersion',
    ]) {
      expect(serialized).not.toContain(leaked);
    }
  });
});
