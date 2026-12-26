import { describe, expect, it } from 'vitest';
import {
  calculatePlanningQuote,
  renderPlanningSessionStartComment,
} from '../src/planning-quote.js';

describe('planning session quote', () => {
  it.each([
    [1, 1],
    [15, 1],
    [16, 2],
    [30, 2],
    [31, 3],
    [60, 3],
    [61, 4],
    [Number.MAX_SAFE_INTEGER, 4],
  ])('quotes %i minutes as %i units', (minutes, units) => {
    expect(calculatePlanningQuote(minutes)).toEqual({
      interviewMinutes: minutes,
      planningUnits: units,
    });
    const comment = renderPlanningSessionStartComment(minutes);
    expect(comment).toContain(`${minutes} minutes`);
    expect(comment).toContain(`${units} planning unit${units === 1 ? '' : 's'}`);
    expect(comment).toContain('specialist rounds, one verifier pass and one approved write');
    expect(comment).toContain('one additional planning unit');
    expect(comment).toContain('Unused units are not charged');
  });

  it.each([0, -0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid interview length %s',
    (minutes) => {
      expect(() => calculatePlanningQuote(minutes)).toThrow(RangeError);
      expect(() => renderPlanningSessionStartComment(minutes)).toThrow(RangeError);
    },
  );
});
