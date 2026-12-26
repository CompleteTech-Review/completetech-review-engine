import { describe, expect, it } from 'vitest';
import { presentReviewQuote } from '../src/review-quote-presentation.js';

const quote = {
  formulaVersion: 1 as const,
  additions: 7,
  deletions: 3,
  presetDepthFactor: 2,
  reviewUnits: 20,
};

describe('pre-run quote presentation', () => {
  it('shows the same unit estimate and size status for both surfaces', () => {
    const result = presentReviewQuote(quote, 10);
    expect(result.title).toBe('Review estimate');
    expect(result.summary).toContain('20 review units');
    expect(result.summary).toContain('10 changed lines');
    expect(result.summary).not.toContain('explicit trigger');
  });

  it('says an explicit trigger is required above the limit', () => {
    expect(presentReviewQuote(quote, 9).summary).toContain('explicit trigger');
  });

  it.each([
    [{ ...quote, reviewUnits: 19 }, 10],
    [{ ...quote, formulaVersion: 2 }, 10],
    [{ ...quote, additions: -1 }, 10],
    [quote, -1],
    [quote, 1.5],
  ])('rejects inconsistent or invalid data', (value, limit) => {
    expect(() => presentReviewQuote(value as typeof quote, limit as number)).toThrow();
  });
});
