import { describe, expect, it } from 'vitest';
import { assessVisualBaselineCorrelation } from '../src/visual-baseline-correlation.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  fingerprint: 'visual-1',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};
const viewport = { width: 1280, height: 720, deviceScaleFactor: 1 };
const baseline = { scope, revision: 'b'.repeat(40), story: 'button--primary', viewport };
const comparison = {
  id: 'comparison-1',
  scope,
  headSha: scope.headSha,
  baselineRevision: baseline.revision,
  story: baseline.story,
  viewport,
  outcome: 'reproduced' as const,
};
const association = {
  comparisonId: comparison.id,
  scope,
  headSha: scope.headSha,
  story: baseline.story,
  viewport,
  findingFingerprint: finding.fingerprint,
  confirmed: true,
};
const execution = {
  comparisonId: comparison.id,
  scope,
  headSha: scope.headSha,
  story: baseline.story,
  viewport,
  baselineRevision: baseline.revision,
  trusted: true,
  tier: 1 as const,
  source: 'test' as const,
};
const input = {
  scope,
  finding,
  complete: true,
  baseline,
  comparisons: [comparison],
  associations: [association],
  executions: [execution],
};

describe('VisualGuard visual baseline correlation', () => {
  it('forwards a confirmed reproduced comparison bound to the selected baseline and full review identity', () => {
    const result = assessVisualBaselineCorrelation(input);
    expect(result.availability).toBe('available');
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.card).toBe(
      'Current CI visual evidence is available and reproduces one or more findings.',
    );
    expect(result.summary).toBe(result.card);
    expect(result.finding.card).toBe('Matching CI evidence reproduces this finding.');
    expect(result.finding.summary).toBe(result.finding.card);
    expect(JSON.stringify(result)).not.toMatch(/image|screenshot|https?:|raw output/i);
  });

  it('keeps same-story comparisons at other viewports separate', () => {
    const result = assessVisualBaselineCorrelation({
      ...input,
      comparisons: [{ ...comparison, viewport: { ...viewport, width: 1440 } }],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.availability).toBe('absent');
    expect(result.card).toBe('No current CI visual evidence is available for this review.');
    expect(result.summary).toBe(result.card);
  });

  it('does not accept a comparison against a baseline other than the independently selected revision', () => {
    const result = assessVisualBaselineCorrelation({
      ...input,
      comparisons: [{ ...comparison, baselineRevision: 'c'.repeat(40) }],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.availability).toBe('absent');
  });

  it('rejects evidence from another repository even when its head SHA matches', () => {
    expect(() =>
      assessVisualBaselineCorrelation({
        ...input,
        comparisons: [{ ...comparison, scope: { ...scope, repositoryId: 9 } }],
      }),
    ).toThrow(/scope mismatch/);
  });

  it('counts a trusted passed comparison as available without promoting the finding', () => {
    const result = assessVisualBaselineCorrelation({
      ...input,
      comparisons: [{ ...comparison, outcome: 'passed' }],
    });
    expect(result.availability).toBe('available');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toBe(
      'Current CI visual evidence is available, but none reproduces a finding.',
    );
    expect(result.summary).toBe(result.card);
  });

  it('preserves incomplete availability when evidence is missing', () => {
    const result = assessVisualBaselineCorrelation({ ...input, complete: false, comparisons: [] });
    expect(result.availability).toBe('unknown');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.card).toBe(
      'Current CI visual evidence availability is unknown because discovery is incomplete.',
    );
    expect(result.summary).toBe(result.card);
  });

  it('requires independent confirmation and trusted execution before forwarding a reproduction', () => {
    for (const override of [
      { associations: [{ ...association, confirmed: false }] },
      { executions: [{ ...execution, trusted: false }] },
    ]) {
      const result = assessVisualBaselineCorrelation({ ...input, ...override });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.finding.card).toBe('No matching CI evidence for this finding.');
    }
  });
});
