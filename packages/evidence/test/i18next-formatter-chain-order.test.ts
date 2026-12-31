import { describe, expect, it } from 'vitest';
import { compareI18nextFormatterChainOrder as compare } from '../src/i18next-formatter-chain-order.js';
import { compareI18nextFormatterParity } from '../src/i18next-formatter-parity.js';

const base = () => ({
  file: 'locales/fr.json',
  source: { greeting: 'Hello {{value, trim, upper}} and {{other, date}}' },
  target: { greeting: 'Bonjour {{other, date}} avec {{value, trim, upper}}' },
  requiredKeys: [['greeting']],
  sourceComplete: true,
  targetComplete: true,
  interpolation: { prefix: '{{', suffix: '}}' },
});

describe('i18next formatter chain order', () => {
  it('ignores prose and placeholder order, reports static_tool, and returns no message bodies', () => {
    const result = compare(base());
    expect(result.diagnostics).toEqual([]);
    expect(result).toMatchObject({ evidenceLevel: 'static_tool', status: 'checked' });
    expect(JSON.stringify(result)).not.toContain('Bonjour');
  });

  it('detects reversal even when both sides contain the same formatter names', () => {
    const result = compare({
      ...base(),
      source: { greeting: '{{v, trim, upper}}' },
      target: { greeting: '{{v, upper, trim}}' },
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-chain',
        path: ['greeting'],
        variable: 'v',
        escaping: 'escaped',
        formatters: ['trim', 'upper'],
      },
      {
        code: 'added-chain',
        path: ['greeting'],
        variable: 'v',
        escaping: 'escaped',
        formatters: ['upper', 'trim'],
      },
    ]);
  });

  it('compares duplicate chain counts while allowing distinct repeated chains', () => {
    const input = {
      ...base(),
      source: { greeting: '{{v, trim, trim}} {{v, upper}} {{v, trim, trim}}' },
      target: { greeting: '{{v, upper}} {{v, trim, trim}}' },
    };
    expect(compare(input).diagnostics).toEqual([
      {
        code: 'missing-chain',
        path: ['greeting'],
        variable: 'v',
        escaping: 'escaped',
        formatters: ['trim', 'trim'],
      },
    ]);
  });

  it('keeps chains attached to variable and escaping mode', () => {
    const result = compare({
      ...base(),
      source: { greeting: '{{a, trim, upper}} {{b, lower, trim}}' },
      target: { greeting: '{{a, lower, trim}} {{b, trim, upper}}' },
    });
    expect(result.diagnostics).toHaveLength(4);
    expect(
      result.diagnostics.filter((d) => d.code === 'missing-chain').map((d) => d.variable),
    ).toEqual(['a', 'b']);
    const escaping = compare({
      ...base(),
      source: { greeting: '{{- v, trim, upper}}' },
      target: { greeting: '{{v, trim, upper}}' },
    });
    expect(escaping.diagnostics).toMatchObject([
      { code: 'added-chain', variable: 'v', escaping: 'escaped' },
      { code: 'missing-chain', variable: 'v', escaping: 'unescaped' },
    ]);
  });

  it('reports missing leaves using completeness and deduplicates required paths', () => {
    const result = compare({
      ...base(),
      requiredKeys: [['gone'], ['gone']],
      source: {},
      target: {},
      sourceComplete: true,
    });
    expect(result.diagnostics).toEqual([{ code: 'missing-source-key', path: ['gone'] }]);
    expect(
      compare({
        ...base(),
        source: { greeting: '{{v, trim, upper}}' },
        target: {},
        targetComplete: true,
      }).diagnostics,
    ).toEqual([{ code: 'missing-key', path: ['greeting'] }]);
    expect(compare({ ...base(), target: {}, targetComplete: false }).diagnostics).toEqual([
      { code: 'unknown-key', path: ['greeting'] },
    ]);
  });

  it('marks unsupported options, nesting, malformed syntax and delimiters inconclusive', () => {
    const cases = [
      { ...base(), interpolation: { prefix: '[[', suffix: ']]' } },
      { ...base(), source: { greeting: '$t(other)' } },
      { ...base(), source: { greeting: '{{v, number(minimumFractionDigits: 2)}}' } },
      { ...base(), source: { greeting: '{{v, trim,, upper}}' } },
      { ...base(), source: { greeting: '{{v, trim, upper' } },
      { ...base(), source: { greeting: 'v}}' } },
      { ...base(), source: { greeting: `{{v, ${Array(33).fill('trim').join(', ')}}}` } },
    ];
    for (const input of cases)
      expect(compare(input)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'unsupported-syntax', path: ['greeting'] }],
      });
    expect(compare({ ...base(), source: { greeting: '{{v}}'.repeat(5_001) } }).status).toBe(
      'inconclusive',
    );
  });

  it('leaves the single-formatter helper unsupported syntax behavior unchanged', () => {
    expect(
      compareI18nextFormatterParity({ ...base(), source: { greeting: '{{v, trim, upper}}' } }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'unsupported-syntax' }] });
  });
});
