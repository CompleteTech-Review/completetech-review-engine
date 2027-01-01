import { describe, expect, it } from 'vitest';
import * as publicApi from '../src/index.js';
import { assessPerfLensJmhComparisonWithAttestation } from '../src/perflens-jmh-comparisons.js';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const BENCHMARK = 'com.example.ParserBench.parse';

const selection = {
  benchmark: BENCHMARK,
  mode: 'avgt' as const,
  params: { size: '1024', codec: 'json' },
  units: 'ms/op',
};

const outcome = {
  baselineRevision: BASE,
  reviewId: 'review-1',
  headSha: HEAD,
  findingId: 'finding-1',
  outcome: 'reproduced' as const,
  source: 'test' as const,
  evidenceRef: 'jmh-comparison-1',
  origin: 'action' as const,
  tier: 1 as const,
};

function sample(params: Record<string, string> = selection.params, benchmark = BENCHMARK) {
  return {
    benchmark,
    mode: 'avgt',
    params,
    primaryMetric: { score: 12, scoreUnit: 'ms/op' },
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    scope: { tenantId: 'tenant-1', installationId: 1, repositoryId: 2, headSha: HEAD },
    finding: { id: 'finding-1', headSha: HEAD, evidenceLevel: 'static_tool' },
    reviewId: 'review-1',
    complete: true,
    selection,
    baseline: { revision: BASE, results: [sample()] },
    current: { revision: HEAD, results: [sample()] },
    attestation: {
      ...outcome,
      benchmark: selection.benchmark,
      mode: selection.mode,
      params: selection.params,
      units: selection.units,
    },
    ...overrides,
  };
}

describe('strict JMH attestation selection', () => {
  it('stays internal and delegates matching independently attested configuration', () => {
    expect('assessPerfLensJmhComparisonWithAttestation' in publicApi).toBe(false);
    expect(assessPerfLensJmhComparisonWithAttestation(input()).evidenceLevel).toBe(
      'test_reproduced',
    );
  });

  it('rejects attestations for another size, benchmark, mode, or units', () => {
    const variants = [
      { params: { size: '64', codec: 'json' } },
      { benchmark: 'com.example.OtherBench.parse' },
      { mode: 'thrpt' },
      { units: 'ops/s' },
    ];
    for (const variant of variants) {
      expect(() =>
        assessPerfLensJmhComparisonWithAttestation(
          input({
            attestation: { ...(input().attestation as object), ...variant },
          }),
        ),
      ).toThrow(/attestation.*selection/i);
    }
  });

  it('selects the attested size and benchmark from mixed revision records', () => {
    const mixed = input({
      baseline: {
        revision: BASE,
        results: [
          sample({ size: '64', codec: 'json' }),
          sample({ size: '1024', codec: 'json' }, 'com.example.OtherBench.parse'),
          sample(),
        ],
      },
      current: {
        revision: HEAD,
        results: [
          sample({ size: '64', codec: 'json' }),
          sample({ size: '1024', codec: 'json' }, 'com.example.OtherBench.parse'),
          sample(),
        ],
      },
    });
    expect(assessPerfLensJmhComparisonWithAttestation(mixed).evidenceLevel).toBe('test_reproduced');
  });

  it('compares parameters canonically and treats omitted and empty maps alike', () => {
    const reordered = input({
      attestation: { ...(input().attestation as object), params: { codec: 'json', size: '1024' } },
    });
    expect(assessPerfLensJmhComparisonWithAttestation(reordered).evidenceLevel).toBe(
      'test_reproduced',
    );

    const emptySelection = { benchmark: BENCHMARK, mode: 'avgt', units: 'ms/op' };
    const emptyBase = {
      ...outcome,
      benchmark: BENCHMARK,
      mode: 'avgt',
      units: 'ms/op',
    };
    const empty = input({
      selection: emptySelection,
      attestation: emptyBase,
      baseline: { revision: BASE, results: [sample({})] },
      current: { revision: HEAD, results: [sample({})] },
    });
    expect(assessPerfLensJmhComparisonWithAttestation(empty).evidenceLevel).toBe('test_reproduced');
  });

  it('retains unknown evidence for missing records and stale revisions', () => {
    const missing = assessPerfLensJmhComparisonWithAttestation(input({ baseline: undefined }));
    expect(missing.evidenceLevel).toBe('static_tool');
    expect(missing.card).toMatch(/availability is unknown/i);

    const stale = assessPerfLensJmhComparisonWithAttestation(
      input({
        current: { revision: 'c'.repeat(40), results: [sample()] },
      }),
    );
    expect(stale.evidenceLevel).toBe('static_tool');
    expect(stale.evidenceRefs).toEqual([]);
  });
});
