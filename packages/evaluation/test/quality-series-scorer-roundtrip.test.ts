import { describe, expect, it } from 'vitest';
import fixture from '../../../fixtures/evaluation/quality-series-scorer-roundtrip-v1/fixture.json' with { type: 'json' };
import { scoreFeedbackPrecisionSeries } from '../src/index.js';

describe('quality series scorer roundtrip fixture', () => {
  it('reproduces the independently calculated grouped points', () => {
    const points = scoreFeedbackPrecisionSeries(
      fixture.findings,
      fixture.trustedInputSignals,
      fixture.runs,
      fixture.boundaries,
    );

    expect(points).toEqual(fixture.expectedPoints);
  });
});
