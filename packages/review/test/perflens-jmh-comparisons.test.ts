import { describe, expect, it } from 'vitest';
import * as publicApi from '../src/index.js';
import { assessPerfLensJmhComparison } from '../src/perflens-jmh-comparisons.js';

const HEAD_SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const OTHER_SHA = 'c'.repeat(40);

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

const selection = {
  benchmark: 'com.example.ParserBench.parse',
  mode: 'avgt' as const,
  params: { codec: 'json', size: '1024' },
  units: 'ms/op',
};

const binding = {
  baselineRevision: BASE_SHA,
  reviewId: 'review-1',
  headSha: HEAD_SHA,
  findingId: finding.id,
  outcome: 'reproduced' as const,
  source: 'test' as const,
  evidenceRef: 'jmh-comparison-1',
  origin: 'action' as const,
  tier: 1 as const,
  units: 'ms/op',
};

function jmhSample(overrides: Record<string, unknown> = {}) {
  return {
    benchmark: selection.benchmark,
    mode: selection.mode,
    params: { ...selection.params },
    primaryMetric: {
      score: 12.5,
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
    selection,
    baseline: {
      revision: BASE_SHA,
      results: [jmhSample({ primaryMetric: { score: 10.0, scoreUnit: 'ms/op' } })],
    },
    current: {
      revision: HEAD_SHA,
      results: [jmhSample({ primaryMetric: { score: 14.5, scoreUnit: 'ms/op' } })],
    },
    binding,
    ...overrides,
  };
}

describe('PerfLens JMH comparison adapter', () => {
  it('stays private and is not exported from @ctr/review', () => {
    expect('assessPerfLensJmhComparison' in publicApi).toBe(false);
  });

  it('delegates a verified regression and promotes evidence level', () => {
    const input = makeInput();
    const before = structuredClone(input);
    const result = assessPerfLensJmhComparison(input);

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['jmh-comparison-1']);
    expect(result.card).toMatch(/Matching CI evidence supports this finding/);
    expect(result.summary).toBe(result.card);
    expect(input).toEqual(before);
  });

  it('respects caller-verified runtime source and preserves stronger existing levels', () => {
    const runtimeResult = assessPerfLensJmhComparison(
      makeInput({
        binding: { ...binding, source: 'runtime', tier: 2 },
      }),
    );
    expect(runtimeResult.evidenceLevel).toBe('runtime_verified');

    const preserved = assessPerfLensJmhComparison(
      makeInput({
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
        binding: { ...binding, source: 'test' },
      }),
    );
    expect(preserved.evidenceLevel).toBe('runtime_verified');
  });

  it('uses the caller outcome and never derives a threshold from scores', () => {
    const passedDespiteHigherScore = assessPerfLensJmhComparison(
      makeInput({
        baseline: {
          revision: BASE_SHA,
          results: [jmhSample({ primaryMetric: { score: 1, scoreUnit: 'ms/op' } })],
        },
        current: {
          revision: HEAD_SHA,
          results: [jmhSample({ primaryMetric: { score: 1000, scoreUnit: 'ms/op' } })],
        },
        binding: { ...binding, outcome: 'passed' },
      }),
    );
    expect(passedDespiteHigherScore.evidenceLevel).toBe('static_tool');
    expect(passedDespiteHigherScore.evidenceRefs).toEqual([]);
    expect(passedDespiteHigherScore.card).toMatch(/none reproduces this finding/);

    const reproducedDespiteLowerScore = assessPerfLensJmhComparison(
      makeInput({
        baseline: {
          revision: BASE_SHA,
          results: [jmhSample({ primaryMetric: { score: 100, scoreUnit: 'ms/op' } })],
        },
        current: {
          revision: HEAD_SHA,
          results: [jmhSample({ primaryMetric: { score: 50, scoreUnit: 'ms/op' } })],
        },
        binding: { ...binding, outcome: 'reproduced' },
      }),
    );
    expect(reproducedDespiteLowerScore.evidenceLevel).toBe('test_reproduced');
    expect(reproducedDespiteLowerScore.evidenceRefs).toEqual(['jmh-comparison-1']);
  });

  it('matches reordered parameter keys canonically', () => {
    const result = assessPerfLensJmhComparison(
      makeInput({
        selection: { ...selection, params: { size: '1024', codec: 'json' } },
        baseline: {
          revision: BASE_SHA,
          results: [
            jmhSample({
              params: { codec: 'json', size: '1024' },
              primaryMetric: { score: 10, scoreUnit: 'ms/op' },
            }),
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [
            jmhSample({
              params: { size: '1024', codec: 'json' },
              primaryMetric: { score: 15, scoreUnit: 'ms/op' },
            }),
          ],
        },
      }),
    );

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['jmh-comparison-1']);
  });

  it('treats omitted params and empty params as equivalent', () => {
    const result = assessPerfLensJmhComparison(
      makeInput({
        selection: {
          benchmark: selection.benchmark,
          mode: 'thrpt',
          units: 'ops/s',
        },
        baseline: {
          revision: BASE_SHA,
          results: [
            {
              benchmark: selection.benchmark,
              mode: 'thrpt',
              primaryMetric: { score: 500, scoreUnit: 'ops/s' },
            },
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [
            {
              benchmark: selection.benchmark,
              mode: 'thrpt',
              params: {},
              primaryMetric: { score: 400, scoreUnit: 'ops/s' },
            },
          ],
        },
        binding: { ...binding, units: 'ops/s' },
      }),
    );

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['jmh-comparison-1']);
  });

  it('selects only the requested size when the same benchmark appears at two sizes', () => {
    const result = assessPerfLensJmhComparison(
      makeInput({
        selection: { ...selection, params: { size: '1024' } },
        baseline: {
          revision: BASE_SHA,
          results: [
            jmhSample({
              params: { size: '64' },
              primaryMetric: { score: 1.0, scoreUnit: 'ms/op' },
            }),
            jmhSample({
              params: { size: '1024' },
              primaryMetric: { score: 10.0, scoreUnit: 'ms/op' },
            }),
          ],
        },
        current: {
          revision: HEAD_SHA,
          results: [
            jmhSample({
              params: { size: '64' },
              primaryMetric: { score: 1.1, scoreUnit: 'ms/op' },
            }),
            jmhSample({
              params: { size: '1024' },
              primaryMetric: { score: 16.0, scoreUnit: 'ms/op' },
            }),
          ],
        },
      }),
    );

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['jmh-comparison-1']);
  });

  it('does not reproduce a stale head or mismatched revision binding', () => {
    for (const override of [
      {
        current: {
          revision: OTHER_SHA,
          results: [jmhSample({ primaryMetric: { score: 15, scoreUnit: 'ms/op' } })],
        },
      },
      { binding: { ...binding, headSha: OTHER_SHA } },
      { binding: { ...binding, baselineRevision: OTHER_SHA } },
      { binding: { ...binding, reviewId: 'review-other' } },
      { binding: { ...binding, findingId: 'finding-other' } },
    ]) {
      const result = assessPerfLensJmhComparison(makeInput(override));
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toMatch(/none reproduces this finding/);
      expect(result.summary).toBe(result.card);
    }

    expect(() =>
      assessPerfLensJmhComparison(makeInput({ finding: { ...finding, headSha: OTHER_SHA } })),
    ).toThrow(/scope mismatch/i);
  });

  it('reports a missing baseline or missing current sample as unknown and incomplete', () => {
    const omittedBaseline = assessPerfLensJmhComparison(makeInput({ baseline: undefined }));
    expect(omittedBaseline.evidenceLevel).toBe('static_tool');
    expect(omittedBaseline.evidenceRefs).toEqual([]);
    expect(omittedBaseline.card).toMatch(/availability is unknown/i);
    expect(omittedBaseline.card).toMatch(/incomplete/i);
    expect(omittedBaseline.summary).toBe(omittedBaseline.card);

    const unmatchedBaseline = assessPerfLensJmhComparison(
      makeInput({
        baseline: {
          revision: BASE_SHA,
          results: [jmhSample({ params: { codec: 'json', size: '64' } })],
        },
      }),
    );
    expect(unmatchedBaseline.evidenceLevel).toBe('static_tool');
    expect(unmatchedBaseline.evidenceRefs).toEqual([]);
    expect(unmatchedBaseline.card).toMatch(/availability is unknown/i);
    expect(unmatchedBaseline.card).toMatch(/incomplete/i);

    const omittedCurrent = assessPerfLensJmhComparison(makeInput({ current: undefined }));
    expect(omittedCurrent.evidenceLevel).toBe('static_tool');
    expect(omittedCurrent.evidenceRefs).toEqual([]);
    expect(omittedCurrent.card).toMatch(/availability is unknown/i);
    expect(omittedCurrent.card).toMatch(/incomplete/i);
  });

  it('rejects ambiguous duplicate samples including reordered parameter keys', () => {
    const dupBaseline = makeInput({
      baseline: {
        revision: BASE_SHA,
        results: [
          jmhSample({
            params: { codec: 'json', size: '1024' },
            primaryMetric: { score: 10, scoreUnit: 'ms/op' },
          }),
          jmhSample({
            params: { size: '1024', codec: 'json' },
            primaryMetric: { score: 11, scoreUnit: 'ms/op' },
          }),
        ],
      },
    });
    expect(() => assessPerfLensJmhComparison(dupBaseline)).toThrow(/duplicate/i);

    const dupCurrent = makeInput({
      current: {
        revision: HEAD_SHA,
        results: [
          jmhSample({ primaryMetric: { score: 12, scoreUnit: 'ms/op' } }),
          jmhSample({ primaryMetric: { score: 13, scoreUnit: 'ms/op' } }),
        ],
      },
    });
    expect(() => assessPerfLensJmhComparison(dupCurrent)).toThrow(/duplicate/i);
  });

  it('rejects mismatched score units before delegating', () => {
    expect(() =>
      assessPerfLensJmhComparison(
        makeInput({
          current: {
            revision: HEAD_SHA,
            results: [jmhSample({ primaryMetric: { score: 14500, scoreUnit: 'us/op' } })],
          },
        }),
      ),
    ).toThrow(/unit/i);

    expect(() =>
      assessPerfLensJmhComparison(
        makeInput({
          baseline: {
            revision: BASE_SHA,
            results: [jmhSample({ primaryMetric: { score: 10, scoreUnit: 'ns/op' } })],
          },
        }),
      ),
    ).toThrow(/unit/i);

    expect(() =>
      assessPerfLensJmhComparison(
        makeInput({
          binding: { ...binding, units: 'ops/s' },
        }),
      ),
    ).toThrow(/unit/i);
  });

  it('rejects nonfinite score values without mutating input', () => {
    for (const badScore of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const bad = makeInput({
        current: {
          revision: HEAD_SHA,
          results: [jmhSample({ primaryMetric: { score: badScore, scoreUnit: 'ms/op' } })],
        },
      });
      const before = structuredClone(bad);
      expect(() => assessPerfLensJmhComparison(bad)).toThrow();
      expect(bad).toEqual(before);
    }
  });

  it('rejects unexpected parameter keys on matching benchmark and mode', () => {
    const unexpected = makeInput({
      current: {
        revision: HEAD_SHA,
        results: [
          jmhSample({
            params: { codec: 'json', size: '1024', threads: '4' },
            primaryMetric: { score: 15, scoreUnit: 'ms/op' },
          }),
        ],
      },
    });
    expect(() => assessPerfLensJmhComparison(unexpected)).toThrow(/unexpected parameter/i);
  });

  it('rejects prototype-polluting parameter keys', () => {
    const params = Object.create(null) as Record<string, string>;
    Object.defineProperty(params, 'constructor', { value: 'bad', enumerable: true });
    expect(() =>
      assessPerfLensJmhComparison(
        makeInput({
          selection: { ...selection, params },
        }),
      ),
    ).toThrow();
  });

  it('returns no profiler output or environment details', () => {
    const input = makeInput({
      baseline: {
        revision: BASE_SHA,
        results: [
          jmhSample({
            primaryMetric: {
              score: 10.0,
              scoreUnit: 'ms/op',
              scorePercentiles: { '99.0': 12.0 },
              rawData: [[9.9, 10.1]],
            },
            secondaryMetrics: {
              'gc.alloc.rate': { score: 123.4, scoreUnit: 'MB/sec' },
              stack: { score: 1.0, scoreUnit: 'samples' },
            },
            jvm: '/opt/jdk-21/bin/java',
            jvmArgs: ['-Xmx2g'],
            jdkVersion: '21.0.5',
            vmName: 'OpenJDK 64-Bit Server VM',
            vmVersion: '21.0.5+11',
            jmhVersion: '1.37',
          }),
        ],
      },
      current: {
        revision: HEAD_SHA,
        results: [
          jmhSample({
            primaryMetric: {
              score: 14.5,
              scoreUnit: 'ms/op',
              scorePercentiles: { '99.0': 17.0 },
              rawData: [[14.0, 15.0]],
            },
            secondaryMetrics: {
              'gc.alloc.rate': { score: 456.7, scoreUnit: 'MB/sec' },
              stack: { score: 2.0, scoreUnit: 'samples' },
            },
            jvm: '/opt/jdk-21/bin/java',
            jvmArgs: ['-Xmx2g', '-XX:+UseG1GC'],
            jdkVersion: '21.0.5',
            vmName: 'OpenJDK 64-Bit Server VM',
            vmVersion: '21.0.5+11',
            jmhVersion: '1.37',
          }),
        ],
      },
    });

    const result = assessPerfLensJmhComparison(input);
    expect(Object.keys(result).sort()).toEqual([
      'card',
      'evidenceLevel',
      'evidenceRefs',
      'summary',
    ]);
    const serialized = JSON.stringify(result);
    for (const leaked of [
      'secondaryMetrics',
      'gc.alloc.rate',
      'OpenJDK',
      '/opt/jdk',
      'UseG1GC',
      'jvmArgs',
      'jdkVersion',
      'vmName',
      'jmhVersion',
      'rawData',
      'scorePercentiles',
      '123.4',
      '456.7',
    ]) {
      expect(serialized).not.toContain(leaked);
    }
  });
});
