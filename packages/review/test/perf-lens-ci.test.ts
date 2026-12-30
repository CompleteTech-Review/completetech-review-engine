import { describe, expect, it } from 'vitest';
import { assessPerfLensCi, assessPerfLensComparison } from '../src/perf-lens-ci.js';
import {
  assessPerfLensCi as publicAssessment,
  assessPerfLensComparison as publicComparison,
  PlatformScoutResponseSchema,
} from '../src/index.js';

const scope = { tenantId: 'tenant-1', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'f1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  findingId: 'f1',
  tool: 'k6' as const,
  origin: 'action' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'reproduced' as const,
  evidenceRef: 'ref-1',
};
const input = { scope, finding, complete: true, evidence: [evidence] };
const comparison = {
  scope,
  finding,
  reviewId: 'review-1',
  complete: true,
  measurements: {
    baseline: { revision: 'b'.repeat(40), metric: 'latency-p95', units: 'ms', value: 100 },
    current: { revision: scope.headSha, metric: 'latency-p95', units: 'ms', value: 125 },
  },
  binding: {
    baselineRevision: 'b'.repeat(40),
    metric: 'latency-p95',
    units: 'ms',
    reviewId: 'review-1',
    headSha: scope.headSha,
    findingId: finding.id,
    outcome: 'reproduced' as const,
    source: 'test' as const,
    evidenceRef: 'comparison-1',
    tool: 'k6' as const,
    origin: 'action' as const,
    tier: 1 as const,
  },
};

describe('PerfLens CI assessment', () => {
  it('ranks only a matched trusted comparison and returns its reference and presentation', () => {
    const result = publicComparison(comparison);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['comparison-1']);
    expect(result.card).toMatch(/Matching CI evidence supports this finding/);
    expect(result.summary).toBe(result.card);
  });
  it('does not reproduce equal values with incompatible units', () => {
    const result = assessPerfLensComparison({
      ...comparison,
      measurements: {
        ...comparison.measurements,
        current: { ...comparison.measurements.current, units: 'seconds', value: 100 },
      },
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toMatch(/none reproduces this finding/);
    expect(result.summary).toBe(result.card);
  });
  it('does not reproduce a different metric even when units match', () => {
    const result = assessPerfLensComparison({
      ...comparison,
      measurements: {
        ...comparison.measurements,
        current: { ...comparison.measurements.current, metric: 'latency-p99' },
      },
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toMatch(/none reproduces this finding/);
    expect(result.summary).toBe(result.card);
  });
  it('does not reproduce a stale baseline binding', () => {
    const result = assessPerfLensComparison({
      ...comparison,
      binding: { ...comparison.binding, baselineRevision: 'c'.repeat(40) },
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toMatch(/none reproduces this finding/);
    expect(result.summary).toBe(result.card);
  });
  it('does not reproduce a measurement collected for a different head', () => {
    const result = assessPerfLensComparison({
      ...comparison,
      measurements: {
        ...comparison.measurements,
        current: { ...comparison.measurements.current, revision: 'c'.repeat(40) },
      },
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toMatch(/none reproduces this finding/);
    expect(result.summary).toBe(result.card);
  });
  it('reports partial collection as unknown without an evidence reference', () => {
    const result = assessPerfLensComparison({
      ...comparison,
      complete: false,
      measurements: { baseline: comparison.measurements.baseline },
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toMatch(/availability is unknown/);
    expect(result.card).toMatch(/incomplete/);
    expect(result.summary).toBe(result.card);
  });
  it('preserves both public exports after merging main', () => {
    expect(publicAssessment(input).evidenceLevel).toBe('test_reproduced');
    expect(PlatformScoutResponseSchema.safeParse({ findings: [] }).success).toBe(true);
  });
  it('accepts the supported tools and normalized CI origins', () => {
    for (const tool of ['k6', 'lighthouse-ci', 'hyperfine', 'criterion-rs', 'jmh', 'profiler']) {
      for (const origin of ['action', 'alert', 'check-run']) {
        expect(
          assessPerfLensCi({ ...input, evidence: [{ ...evidence, tool, origin }] }).evidenceLevel,
        ).toBe('test_reproduced');
      }
    }
  });
  it('rejects padded identifiers in both the request and evidence', () => {
    for (const bad of [
      { ...input, finding: { ...finding, id: 'f1 ' } },
      { ...input, evidence: [{ ...evidence, findingId: 'f1 ' }] },
      { ...input, scope: { ...scope, tenantId: 'tenant-1 ' } },
      { ...input, evidence: [{ ...evidence, tenantId: 'tenant-1 ' }] },
      { ...input, evidence: [{ ...evidence, evidenceRef: 'ref-1 ' }] },
    ]) {
      expect(() => assessPerfLensCi(bad)).toThrow();
    }
  });
  it('limits nonmatching incomplete snapshot claims to available records in both outputs', () => {
    const result = assessPerfLensCi({
      ...input,
      complete: false,
      evidence: [{ ...evidence, outcome: 'passed' }],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    for (const text of [result.card, result.summary]) {
      expect(text).toMatch(/available records/i);
      expect(text).toMatch(/incomplete/i);
      expect(text).toMatch(/reproduces this finding/i);
    }
  });
  it('raises only for explicitly correlated reproduced results and preserves stronger levels', () => {
    expect(assessPerfLensCi(input).evidenceLevel).toBe('test_reproduced');
    expect(
      assessPerfLensCi({
        ...input,
        evidence: [{ ...evidence, tool: 'profiler', tier: 2, source: 'runtime' }],
      }).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessPerfLensCi({ ...input, finding: { ...finding, evidenceLevel: 'runtime_verified' } })
        .evidenceLevel,
    ).toBe('runtime_verified');
    for (const item of [
      { ...evidence, findingId: 'other' },
      { ...evidence, outcome: 'passed' },
      { ...evidence, outcome: 'inconclusive' },
    ]) {
      expect(assessPerfLensCi({ ...input, evidence: [item] }).evidenceLevel).toBe('static_tool');
    }
  });
  it('reports availability separately from matching, including incomplete snapshots', () => {
    const empty = assessPerfLensCi({ ...input, evidence: [] });
    expect(empty.card).toMatch(/No CI evidence/);
    expect(empty.summary).toBe(empty.card);
    expect(assessPerfLensCi({ ...input, complete: false, evidence: [] }).card).toMatch(/unknown/i);
    expect(
      assessPerfLensCi({ ...input, evidence: [{ ...evidence, findingId: 'other' }] }).card,
    ).toMatch(/none reproduces/);
    expect(assessPerfLensCi({ ...input, complete: false }).card).toMatch(/incomplete/);
  });
  it('rejects wrong tenant, installation, repository, head and invalid tool or tier without mutation', () => {
    for (const change of [
      { tenantId: 'other' },
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tool: 'untrusted' },
      { tier: 0 },
      { origin: 'other' },
      { source: 'other' },
    ]) {
      const bad = { ...input, evidence: [{ ...evidence, ...change }] };
      const before = structuredClone(bad);
      expect(() => assessPerfLensCi(bad)).toThrow();
      expect(bad).toEqual(before);
    }
    expect(() =>
      assessPerfLensCi({ ...input, finding: { ...finding, headSha: 'b'.repeat(40) } }),
    ).toThrow();
    expect(() =>
      assessPerfLensCi({ ...input, scope: { ...scope, headSha: 'b'.repeat(40) } }),
    ).toThrow();
  });
  it('returns only matching references, deduplicated and sorted', () => {
    expect(
      assessPerfLensCi({
        ...input,
        evidence: [
          evidence,
          { ...evidence, evidenceRef: 'a' },
          evidence,
          { ...evidence, findingId: 'other' },
        ],
      }).evidenceRefs,
    ).toEqual(['a', 'ref-1']);
  });
});
