import { describe, expect, it } from 'vitest';
import { overlongAssignmentKeySpan, QUOTED_ASSIGNMENT_VALUE } from '../src/assignment-key.js';

describe('assignment key boundaries', () => {
  const marker = 'field';

  it.each(['"', "'"])('counts interior padding at the bound with %s quotes', (quote) => {
    for (const width of [500, 501]) {
      const padding = '\t' + ' '.repeat(width - 1);
      for (const [before, after] of [
        [padding, ' '],
        [' ', padding],
      ]) {
        const body = before + marker + after;
        const input = quote + body + quote + ' \t: example';
        const markerStart = input.indexOf(marker);
        expect(
          overlongAssignmentKeySpan(input, markerStart, marker.length, markerStart, marker.length),
        ).toEqual(width === 500 ? undefined : { start: 1, end: body.length + 1 });
      }
    }
  });

  it('keeps separator padding outside the key span', () => {
    const input = 'field' + ' '.repeat(501) + '= example';
    expect(overlongAssignmentKeySpan(input, 0, marker.length, 0, marker.length)).toBeUndefined();
  });
});

describe('quoted assignment value boundaries', () => {
  const value = new RegExp('^' + QUOTED_ASSIGNMENT_VALUE);

  it.each([
    ['"alpha";beta', '"alpha";beta'],
    ["'alpha';beta", "'alpha';beta"],
    ['alpha;beta', 'alpha;beta'],
    ['"alpha; beta"; status=ready', '"alpha; beta"'],
    ['alpha; "status flag":ready', 'alpha'],
    [['alpha; status', ' '.repeat(65), '=ready'].join(''), 'alpha'],
    ['alpha; status\n=ready', 'alpha'],
  ])('reads the complete value from %s', (input, expected) => {
    expect(value.exec(input)?.[0]).toBe(expected);
  });
});
