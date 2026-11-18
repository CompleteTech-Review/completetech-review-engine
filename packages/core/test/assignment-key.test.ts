import { describe, expect, it } from 'vitest';
import {
  overlongAssignmentKeySpan,
  overlongQuotedAssignmentKeySpans,
  QUOTED_ASSIGNMENT_VALUE,
} from '../src/assignment-key.js';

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

  it.each(['"', "'"])('counts words and punctuation inside %s quotes', (quote) => {
    for (const width of [500, 501]) {
      const description = 'sample name / '.padEnd(width, '.');
      for (const body of [description + marker, marker + description]) {
        const input = `tag="example", ${quote}${body}${quote}\t: ready`;
        const start = input.indexOf(body);
        expect([...overlongQuotedAssignmentKeySpans(input, /field/i)]).toEqual(
          width === 500 ? [] : [{ start, end: start + body.length }],
        );
      }
    }
  });

  it.each(['"', "'"])('retains the existing bounded post-quote grammar for %s', (quote) => {
    const body = 'description / '.padEnd(501, '.') + marker;
    const expected = [{ start: 1, end: body.length + 1 }];
    const header = quote + body + quote;
    expect([...overlongQuotedAssignmentKeySpans(header + ' suffix = ready', /field/i)]).toEqual(
      expected,
    );
    expect([
      ...overlongQuotedAssignmentKeySpans(header + '.'.repeat(501) + '= ready', /field/i),
    ]).toEqual([]);
  });

  it('requires a closing quote on the same line and an assignment delimiter', () => {
    const description = 'sample name / '.padEnd(501, '.') + marker;
    for (const input of [`"${description}" ready`, `"${description}\n": ready`]) {
      expect([...overlongQuotedAssignmentKeySpans(input, /field/i)]).toEqual([]);
    }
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
