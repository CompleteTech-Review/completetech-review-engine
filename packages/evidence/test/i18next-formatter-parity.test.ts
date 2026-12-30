import { describe, expect, it } from 'vitest';
import { compareI18nextFormatterParity } from '../src/i18next-formatter-parity.js';

const base = () => ({
  file: 'locales/fr.json',
  source: { greeting: 'Hello {{name}}, {{when, date}} and {{amount, number}}' },
  target: { greeting: 'Pour {{amount, number}} le {{when, date}}, bonjour {{name}}' },
  requiredKeys: [['greeting']],
  sourceComplete: true,
  targetComplete: true,
  interpolation: { prefix: '{{', suffix: '}}' },
});

describe('i18next formatter parity', () => {
  it('ignores prose and token order and returns static tool attribution without message text', () => {
    const result = compareI18nextFormatterParity(base());
    expect(result.diagnostics).toEqual([]);
    expect(result).toMatchObject({
      file: 'locales/fr.json',
      evidenceLevel: 'static_tool',
      status: 'checked',
    });
    expect(JSON.stringify(result)).not.toContain('bonjour');
  });

  it('detects removed and changed formatter names per variable identity', () => {
    const result = compareI18nextFormatterParity({
      ...base(),
      source: { greeting: '{{day, date}} {{count, number}}' },
      target: { greeting: '{{day, datetime}} {{count}}' },
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-formatter',
        path: ['greeting'],
        variable: 'count',
        escaping: 'escaped',
        formatter: 'number',
      },
      { code: 'added-formatter', path: ['greeting'], variable: 'count', escaping: 'escaped' },
      {
        code: 'missing-formatter',
        path: ['greeting'],
        variable: 'day',
        escaping: 'escaped',
        formatter: 'date',
      },
      {
        code: 'added-formatter',
        path: ['greeting'],
        variable: 'day',
        escaping: 'escaped',
        formatter: 'datetime',
      },
    ]);
  });

  it('keeps repeated variable formatters distinct and ignores repeated identical tokens', () => {
    const input = {
      ...base(),
      source: { greeting: '{{value, date}} {{value, number}} {{value, date}}' },
      target: { greeting: '{{value, number}} {{value, date}}' },
    };
    expect(compareI18nextFormatterParity(input).diagnostics).toEqual([]);
    expect(
      compareI18nextFormatterParity({ ...input, target: { greeting: '{{value, number}}' } })
        .diagnostics,
    ).toEqual([
      {
        code: 'missing-formatter',
        path: ['greeting'],
        variable: 'value',
        escaping: 'escaped',
        formatter: 'date',
      },
    ]);
  });

  it('preserves escaping mode in variable identity', () => {
    const result = compareI18nextFormatterParity({
      ...base(),
      source: { greeting: '{{- value, html}}' },
      target: { greeting: '{{value, html}}' },
    });
    expect(result.diagnostics).toMatchObject([
      { code: 'added-formatter', variable: 'value', escaping: 'escaped', formatter: 'html' },
      { code: 'missing-formatter', variable: 'value', escaping: 'unescaped', formatter: 'html' },
    ]);
  });

  it('marks custom delimiters, nested calls, formatter arguments, and ambiguous or malformed syntax inconclusive', () => {
    const cases = [
      { ...base(), interpolation: { prefix: '[[', suffix: ']]' } },
      { ...base(), source: { greeting: '$t(other)' } },
      { ...base(), source: { greeting: '{{value, number(minimumFractionDigits: 2)}}' } },
      { ...base(), source: { greeting: '{{value, date, number}}' } },
      { ...base(), source: { greeting: '{{value' } },
      { ...base(), source: { greeting: 'value}}' } },
    ];
    for (const input of cases) {
      expect(compareI18nextFormatterParity(input)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'unsupported-syntax', path: ['greeting'] }],
      });
    }
  });

  it('bounds malformed interpolation and validates input trees and paths', () => {
    const tooMany = '{{v, date}}'.repeat(5_001);
    expect(
      compareI18nextFormatterParity({ ...base(), source: { greeting: tooMany } }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'unsupported-syntax' }] });
    expect(() =>
      compareI18nextFormatterParity({ ...base(), source: { greeting: ['bad'] } }),
    ).toThrow('invalid resource tree');
    expect(() => compareI18nextFormatterParity({ ...base(), requiredKeys: [[]] })).toThrow(
      'invalid path',
    );
  });
});
