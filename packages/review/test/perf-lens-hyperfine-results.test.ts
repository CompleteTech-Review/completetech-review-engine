import { describe, expect, it } from 'vitest';
import { assessPerfLensHyperfineResults } from '../src/perf-lens-hyperfine-results.js';

const scope = { tenantId: 'tenant-1', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const result = (
  median: number,
  exitCodes = [0, 0, 0],
  times = [median * 0.9, median, median * 1.1],
) => ({
  command: 'private command text',
  mean: median,
  stddev: 0.1,
  median,
  user: 0.1,
  system: 0.1,
  min: median * 0.9,
  max: median * 1.1,
  times,
  exit_codes: exitCodes,
});
const base = {
  scope,
  finding,
  reviewId: 'review-1',
  complete: true,
  baseline: {
    runId: 'baseline-run',
    revision: 'b'.repeat(40),
    cases: [
      { caseId: 'case-a', result: result(0.2) },
      { caseId: 'case-b', result: result(0.4) },
    ],
  },
  current: {
    runId: 'current-run',
    revision: scope.headSha,
    cases: [
      { caseId: 'case-b', result: result(0.8) },
      { caseId: 'case-a', result: result(0.3) },
    ],
  },
  binding: {
    baselineRunId: 'baseline-run',
    currentRunId: 'current-run',
    baselineRevision: 'b'.repeat(40),
    metric: 'median-duration',
    units: 's',
    reviewId: 'review-1',
    headSha: scope.headSha,
    findingId: finding.id,
    outcome: 'reproduced' as const,
    source: 'test' as const,
    evidenceRef: 'hyperfine-comparison-1',
    origin: 'action' as const,
    tier: 1 as const,
  },
};

describe('PerfLens hyperfine result adapter', () => {
  it('pairs reordered cases by trusted case IDs and forwards the attested verdict', () => {
    const output = assessPerfLensHyperfineResults(base);
    expect(output.evidenceLevel).toBe('test_reproduced');
    expect(output.evidenceRefs).toEqual(['hyperfine-comparison-1']);
    expect(output.card).toContain('Matching CI evidence');
    expect(JSON.stringify(output)).not.toContain('private command text');
  });

  it('does not accept failed commands or unequal sample counts', () => {
    for (const current of [
      {
        ...base.current,
        cases: [{ ...base.current.cases[0]!, result: result(0.8, [1]) }, base.current.cases[1]!],
      },
      {
        ...base.current,
        cases: [
          { ...base.current.cases[0]!, result: result(0.8, [0], [0.7]) },
          base.current.cases[1]!,
        ],
      },
    ]) {
      const output = assessPerfLensHyperfineResults({ ...base, current });
      expect(output.evidenceLevel).toBe('static_tool');
      expect(output.evidenceRefs).toEqual([]);
    }
  });

  it('keeps missing baseline and stale current head distinguishable from a measured pass', () => {
    const missing = assessPerfLensHyperfineResults({ ...base, baseline: undefined });
    expect(missing.evidenceLevel).toBe('static_tool');
    expect(missing.card).toContain('unknown');
    const stale = assessPerfLensHyperfineResults({
      ...base,
      current: { ...base.current, revision: 'c'.repeat(40) },
    });
    expect(stale.evidenceLevel).toBe('static_tool');
    expect(stale.evidenceRefs).toEqual([]);
  });

  it('rejects conflicting units and does not infer a regression from the values', () => {
    const conflict = assessPerfLensHyperfineResults({
      ...base,
      binding: { ...base.binding, units: 'ms' },
    });
    expect(conflict.evidenceLevel).toBe('static_tool');
    expect(conflict.evidenceRefs).toEqual([]);

    const measuredPass = assessPerfLensHyperfineResults({
      ...base,
      binding: { ...base.binding, outcome: 'passed' },
    });
    expect(measuredPass.evidenceLevel).toBe('static_tool');
    expect(measuredPass.evidenceRefs).toEqual([]);
  });

  it('requires matching review and finding associations and finite durations', () => {
    for (const input of [
      { ...base, binding: { ...base.binding, reviewId: 'other-review' } },
      { ...base, binding: { ...base.binding, findingId: 'other-finding' } },
    ]) {
      expect(assessPerfLensHyperfineResults(input).evidenceRefs).toEqual([]);
    }
    expect(() =>
      assessPerfLensHyperfineResults({
        ...base,
        current: {
          ...base.current,
          cases: [
            { ...base.current.cases[0]!, result: result(Number.NaN) },
            base.current.cases[1]!,
          ],
        },
      }),
    ).toThrow();
    expect(() =>
      assessPerfLensHyperfineResults({
        ...base,
        binding: { ...base.binding, source: 'runtime' },
      }),
    ).toThrow();
  });
});
