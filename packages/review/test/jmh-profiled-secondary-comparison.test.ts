import { describe, expect, it } from 'vitest';
import * as publicApi from '../src/index.js';
import {
  assessPerfLensJmhEnvironmentFit,
  assessPerfLensJmhSecondaryEnvironmentFit,
} from '../src/perflens-jmh-environment-fit.js';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const OTHER = 'c'.repeat(40);

const scope = {
  tenantId: 'tenant-1',
  installationId: 7,
  repositoryId: 9,
  headSha: HEAD,
};

const finding = {
  id: 'finding-1',
  headSha: HEAD,
  evidenceLevel: 'static_tool' as const,
};

const selection = {
  benchmark: 'com.example.ParserBench.parse',
  mode: 'avgt' as const,
  params: { codec: 'json', size: '1024' },
  metricKey: 'gc.alloc.rate.norm',
  units: 'B/op',
};

const binding = {
  baselineRevision: BASE,
  reviewId: 'review-1',
  headSha: HEAD,
  findingId: finding.id,
  outcome: 'reproduced' as const,
  source: 'test' as const,
  evidenceRef: 'jmh-secondary-env-1',
  origin: 'action' as const,
  tier: 1 as const,
  metricKey: selection.metricKey,
  units: selection.units,
};

function sample(overrides: Record<string, unknown> = {}) {
  return {
    benchmark: selection.benchmark,
    mode: selection.mode,
    params: { ...selection.params },
    // Unrelated primary score that improved or moved independently.
    primaryMetric: { score: 100, scoreUnit: 'ms/op' },
    secondaryMetrics: {
      'gc.alloc.rate': { score: 128, scoreUnit: 'MB/sec' },
      'gc.alloc.rate.norm': { score: 64, scoreUnit: 'B/op' },
    },
    ...overrides,
  };
}

function makeComparison(overrides: Record<string, unknown> = {}) {
  return {
    scope,
    finding,
    reviewId: 'review-1',
    complete: true,
    selection,
    baseline: { revision: BASE, results: [sample()] },
    current: {
      revision: HEAD,
      results: [
        sample({
          primaryMetric: { score: 10, scoreUnit: 'ms/op' },
          secondaryMetrics: {
            'gc.alloc.rate': { score: 128, scoreUnit: 'MB/sec' },
            'gc.alloc.rate.norm': { score: 256, scoreUnit: 'B/op' },
          },
        }),
      ],
    },
    binding,
    ...overrides,
  };
}

function profile(
  side: 'base' | 'candidate',
  revision: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    side,
    repositoryId: 9,
    installationId: 7,
    reviewedHeadSha: HEAD,
    revision,
    benchmark: selection.benchmark,
    runtimeId: 'jdk-21-linux-x64',
    harnessId: 'jmh-1.37',
    machineProfileId: 'runner-large-v3',
    ...overrides,
  };
}

function run(
  comparisonOverride: Record<string, unknown> = {},
  environments = [profile('base', BASE), profile('candidate', HEAD)],
) {
  return assessPerfLensJmhSecondaryEnvironmentFit({
    comparison: makeComparison(comparisonOverride),
    environments,
  });
}

describe('PerfLens JMH profiled secondary metric comparison', () => {
  it('stays private and preserves the primary environment-fit entry point', () => {
    expect('assessPerfLensJmhSecondaryEnvironmentFit' in publicApi).toBe(false);
    expect('assessPerfLensJmhEnvironmentFit' in publicApi).toBe(false);
    expect(typeof assessPerfLensJmhEnvironmentFit).toBe('function');
  });

  it('delegates a matching secondary regression alongside an unrelated primary score', () => {
    const result = run();
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['jmh-secondary-env-1']);
    expect(result.card).toMatch(/matching ci evidence/i);
    expect(result.summary).toBe(result.card);
  });

  it('returns no new evidence refs when machine, runtime or harness profile changes', () => {
    for (const key of ['machineProfileId', 'runtimeId', 'harnessId'] as const) {
      const result = run({}, [
        profile('base', BASE),
        profile('candidate', HEAD, { [key]: 'different-profile-value' }),
      ]);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toMatch(/inconclusive.*profiles differ/i);
      expect(result.summary).toBe(result.card);
    }
  });

  it('treats stale revisions, repositories, installations and reviewed heads as unavailable', () => {
    const staleProfiles: Array<{
      label: string;
      override: Record<string, unknown>;
      comparisonOverride?: Record<string, unknown>;
    }> = [
      { label: 'stale base revision', override: { revision: OTHER } },
      { label: 'stale repository', override: { repositoryId: 10 } },
      { label: 'stale installation', override: { installationId: 8 } },
      { label: 'stale reviewed head', override: { reviewedHeadSha: OTHER } },
      {
        label: 'swapped baseline/current revisions',
        override: {},
        comparisonOverride: {
          baseline: { revision: HEAD, results: [sample()] },
          current: { revision: BASE, results: [sample()] },
        },
      },
    ];

    for (const { override, comparisonOverride } of staleProfiles) {
      const result = run(comparisonOverride ?? {}, [
        profile('base', BASE, override),
        profile('candidate', HEAD),
      ]);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toMatch(/unknown.*profile data is incomplete/i);
      expect(result.summary).toBe(result.card);
    }
  });

  it('reports missing profiles as unknown with no new evidence refs', () => {
    for (const environments of [[], [profile('base', BASE)], [profile('candidate', HEAD)]]) {
      const result = run({}, environments);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toMatch(/unknown.*profile data is incomplete/i);
      expect(result.summary).toBe(result.card);
    }
  });

  it('rejects conflicting duplicate profiles for the same bound side', () => {
    expect(() =>
      run({}, [
        profile('base', BASE),
        profile('base', BASE, { runtimeId: 'other-runtime' }),
        profile('candidate', HEAD),
      ]),
    ).toThrow(/conflicting duplicate/i);

    expect(() =>
      run({}, [
        profile('base', BASE),
        profile('candidate', HEAD),
        profile('candidate', HEAD, { machineProfileId: 'other-machine' }),
      ]),
    ).toThrow(/conflicting duplicate/i);
  });

  it('rejects conflicting units across selection, binding and secondary metric scores', () => {
    expect(() =>
      run({
        current: {
          revision: HEAD,
          results: [
            sample({
              secondaryMetrics: {
                'gc.alloc.rate.norm': { score: 256, scoreUnit: 'MB/sec' },
              },
            }),
          ],
        },
      }),
    ).toThrow(/unit mismatch/i);

    expect(() =>
      run({
        binding: { ...binding, units: 'MB/sec' },
      }),
    ).toThrow(/unit mismatch/i);
  });

  it('preserves an already stronger finding level across available and unavailable outcomes', () => {
    const strongerFinding = { ...finding, evidenceLevel: 'runtime_verified' as const };

    const matched = run({ finding: strongerFinding });
    expect(matched.evidenceLevel).toBe('runtime_verified');
    expect(matched.evidenceRefs).toEqual(['jmh-secondary-env-1']);

    const missing = run({ finding: strongerFinding }, []);
    expect(missing.evidenceLevel).toBe('runtime_verified');
    expect(missing.evidenceRefs).toEqual([]);

    const mismatched = run({ finding: strongerFinding }, [
      profile('base', BASE),
      profile('candidate', HEAD, { machineProfileId: 'other-machine' }),
    ]);
    expect(mismatched.evidenceLevel).toBe('runtime_verified');
    expect(mismatched.evidenceRefs).toEqual([]);
  });

  it('validates comparison scope and finding evidence level before any early return', () => {
    expect(() =>
      run(
        {
          scope: { ...scope, tenantId: '  tenant-1  ' },
        },
        [],
      ),
    ).toThrow();

    expect(() =>
      run(
        {
          finding: { ...finding, evidenceLevel: 'not_a_real_level' },
        },
        [],
      ),
    ).toThrow();

    expect(() =>
      run(
        {
          finding: { ...finding, headSha: OTHER },
        },
        [],
      ),
    ).toThrow(/scope mismatch/i);

    expect(() =>
      run(
        {
          finding: { ...finding, headSha: OTHER },
        },
        [profile('base', BASE), profile('candidate', HEAD, { runtimeId: 'other-runtime' })],
      ),
    ).toThrow(/scope mismatch/i);
  });

  it('omits machine details and raw profiler metadata from card and summary', () => {
    const result = run(
      {
        baseline: {
          revision: BASE,
          results: [
            sample({
              jvmArgs: ['-Xmx2g', '-XX:+UseG1GC'],
              host: 'secret-builder-42',
              vmVersion: '21.0.2+13',
              secondaryMetrics: {
                'gc.alloc.rate.norm': {
                  score: 64,
                  scoreUnit: 'B/op',
                  scoreError: 1.5,
                  rawData: [[63, 64, 65]],
                },
              },
            }),
          ],
        },
        current: {
          revision: HEAD,
          results: [
            sample({
              jvmArgs: ['-Xmx4g', '-XX:+UseZGC'],
              host: 'secret-builder-99',
              vmVersion: '21.0.3+9',
              secondaryMetrics: {
                'gc.alloc.rate.norm': {
                  score: 256,
                  scoreUnit: 'B/op',
                  scoreError: 2.0,
                  rawData: [[254, 256, 258]],
                },
              },
            }),
          ],
        },
      },
      [
        profile('base', BASE, {
          runtimeId: 'jdk-21-secret-runtime',
          harnessId: 'jmh-secret-harness',
          machineProfileId: 'runner-secret-machine',
        }),
        profile('candidate', HEAD, {
          runtimeId: 'jdk-21-secret-runtime',
          harnessId: 'jmh-secret-harness',
          machineProfileId: 'runner-secret-machine',
        }),
      ],
    );

    const text = `${result.card}\n${result.summary}`;
    expect(text).not.toMatch(/secret-builder|Xmx|UseG1GC|UseZGC|21\.0\.|rawData|scoreError/i);
    expect(text).not.toMatch(/secret-runtime|secret-harness|secret-machine/i);
  });
});
