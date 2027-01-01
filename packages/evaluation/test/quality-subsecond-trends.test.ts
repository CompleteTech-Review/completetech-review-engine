import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/quality-subsecond-trends-v1/fixture.json' with { type: 'json' };
import { scoreFeedbackPrecisionSeries } from '../src/index.js';

describe('quality subsecond trends fixture', () => {
  it('produces canonical sub-second and sub-millisecond precision points in chronological order', () => {
    const points = scoreFeedbackPrecisionSeries(
      fixture.findings,
      fixture.trustedInputSignals,
      fixture.runs,
      fixture.boundaries,
    );

    expect(points).toEqual(fixture.expectedPoints);
  });

  it('produces the same canonical points regardless of boundary input order', () => {
    const scrambledBoundaries = [...fixture.boundaries].reverse();
    const points = scoreFeedbackPrecisionSeries(
      fixture.findings,
      fixture.trustedInputSignals,
      fixture.runs,
      scrambledBoundaries,
    );

    expect(points).toEqual(fixture.expectedPoints);
  });
});
