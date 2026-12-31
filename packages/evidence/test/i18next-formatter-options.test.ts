import { describe, expect, it } from 'vitest';
import { compareI18nextFormatterOptions } from '../src/i18next-formatter-options.js';

const base = () => ({
  file: 'locales/fr.json',
  source: { amount: '{{price, number(currency: USD)}}' },
  target: { amount: '{{price, number(currency: USD)}}' },
  requiredKeys: [['amount']],
  sourceComplete: true,
  targetComplete: true,
  interpolation: { prefix: '{{', suffix: '}}' },
});

describe('i18next formatter option parity', () => {
  it('tracks explicit currencies and units by variable and formatter identity', () => {
    const result = compareI18nextFormatterOptions({
      ...base(),
      source: { amount: '{{a, number(currency: USD)}} {{b, number(unit: kilometer)}}' },
      target: { amount: '{{a, number(currency: EUR)}} {{b, number(unit: mile)}}' },
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-option',
        path: ['amount'],
        variable: 'a',
        formatter: 'number',
        option: 'currency',
        sourceValue: 'USD',
        targetValue: 'EUR',
      },
      {
        code: 'changed-option',
        path: ['amount'],
        variable: 'b',
        formatter: 'number',
        option: 'unit',
        sourceValue: 'kilometer',
        targetValue: 'mile',
      },
    ]);
  });

  it('normalizes option order and whitespace and preserves repeated occurrences', () => {
    const input = {
      ...base(),
      source: { amount: '{{x, number(unit: mile, currency: USD)}} {{x, number(currency: EUR)}}' },
      target: {
        amount: '{{x, number(currency: EUR)}} {{x, number( unit: mile , currency : USD )}}',
      },
    };
    expect(compareI18nextFormatterOptions(input).diagnostics).toEqual([]);
    expect(
      compareI18nextFormatterOptions({
        ...input,
        target: { amount: '{{x, number(currency: EUR)}}' },
      }).diagnostics,
    ).toEqual([
      {
        code: 'missing-option',
        path: ['amount'],
        variable: 'x',
        formatter: 'number',
        option: 'currency',
        value: 'USD',
      },
      {
        code: 'missing-option',
        path: ['amount'],
        variable: 'x',
        formatter: 'number',
        option: 'unit',
        value: 'mile',
      },
    ]);
  });

  it('does not pair changed options across distinct variables or escaping modes', () => {
    const result = compareI18nextFormatterOptions({
      ...base(),
      source: { amount: '{{a, number(currency: USD)}} {{- b, number(unit: mile)}}' },
      target: { amount: '{{a, number(currency: EUR)}} {{b, number(unit: km)}}' },
    });
    expect(result.diagnostics).toHaveLength(3);
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'changed-option',
      'added-option',
      'missing-option',
    ]);
  });

  it('marks duplicate names, nested expressions and malformed options unsupported', () => {
    for (const message of [
      '{{x, number(currency: USD, currency: EUR)}}',
      '{{x, number(unit: foo(bar))}}',
      '{{x, number(currency: )}}',
    ]) {
      expect(
        compareI18nextFormatterOptions({ ...base(), source: { amount: message } }),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'unsupported-syntax' }],
      });
    }
  });

  it('keeps missing keys inconclusive when the resource tree is incomplete', () => {
    expect(
      compareI18nextFormatterOptions({ ...base(), target: {}, targetComplete: false }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unknown-key' }],
    });
  });
});
