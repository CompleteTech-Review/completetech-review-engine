import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/quality-alert-series-roundtrip-v1/fixture.json' with { type: 'json' };
import { detectFeedbackAcceptanceDrops } from '../src/feedback-alerts.js';
import { scoreFeedbackPrecisionSeries } from '../src/feedback-precision.js';

describe('quality alert and series roundtrip', () => {
  it('reproduces both revisions and attributes the drop only to the changed findings', () => {
    const { findings, signals, runs, boundaries } = fixture.request;
    expect(boundaries).toHaveLength(2);
    const points = scoreFeedbackPrecisionSeries(findings, signals, runs, boundaries);
    const { candidates } = detectFeedbackAcceptanceDrops({
      ...fixture.request,
      boundaries: [boundaries[0]!, boundaries[1]!],
    });

    expect(points).toEqual(fixture.expectedPoints);
    expect(candidates).toEqual(fixture.expectedCandidates);
    expect(candidates).toHaveLength(1);
    const candidate = candidates[0]!;
    expect([candidate.previous, candidate.current]).toEqual(
      points.filter((point) => point.modelRevision === 'rev-2'),
    );
    expect(candidate.findingIds).toEqual(['finding-2b', 'finding-2c']);
  });
});
