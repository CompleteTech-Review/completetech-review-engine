import { describe, expect, it } from 'vitest';
import { compareI18nextInterpolationDelimiters as compare } from '../src/i18next-interpolation-delimiters.js';

const base = () => ({
  file: 'locales/fr.json',
  beforeInterpolation: { prefix: '{{', suffix: '}}' },
  afterInterpolation: { prefix: '[[', suffix: ']]' },
  before: [
    {
      namespace: 'common',
      message: 'welcome',
      text: 'Bonjour {{name}}',
      declaredVariables: ['name'],
    },
  ],
  after: [
    {
      namespace: 'common',
      message: 'welcome',
      text: 'Bonjour {{name}}',
      declaredVariables: ['name'],
    },
  ],
});

describe('i18next interpolation delimiter evidence', () => {
  it('finds unchanged tokens made literal by a configuration change', () => {
    expect(compare(base())).toMatchObject({
      status: 'checked',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'variable-became-literal',
          namespace: 'common',
          message: 'welcome',
          variable: 'name',
          count: 1,
        },
      ],
    });
  });

  it('accepts resources migrated with the delimiter update and reports newly interpreted undeclared values', () => {
    const input = base();
    input.after = [
      {
        namespace: 'common',
        message: 'welcome',
        text: 'Bonjour [[name]] et [[guest]]',
        declaredVariables: ['name'],
      },
    ];
    expect(compare(input).diagnostics).toEqual([
      {
        code: 'undeclared-variable',
        namespace: 'common',
        message: 'welcome',
        variable: 'guest',
        count: 1,
      },
    ]);
  });

  it('counts repeated losses and additions and isolates namespaces', () => {
    const input = {
      ...base(),
      before: [
        { namespace: 'a', message: 'same', text: '{{name}} {{name}}', declaredVariables: ['name'] },
        { namespace: 'b', message: 'same', text: '{{name}}', declaredVariables: ['name'] },
      ],
      after: [
        { namespace: 'a', message: 'same', text: '[[name]]', declaredVariables: ['name'] },
        {
          namespace: 'b',
          message: 'same',
          text: '[[name]] [[other]] [[other]]',
          declaredVariables: ['name'],
        },
      ],
    };
    expect(compare(input).diagnostics).toEqual([
      {
        code: 'variable-became-literal',
        namespace: 'a',
        message: 'same',
        variable: 'name',
        count: 1,
      },
      { code: 'undeclared-variable', namespace: 'b', message: 'same', variable: 'other', count: 2 },
    ]);
  });

  it('keeps diagnostic output free of resource contents and is deterministic across input order', () => {
    const first = compare({
      ...base(),
      before: [
        ...base().before,
        { namespace: 'z', message: 'z', text: '{{secret}}', declaredVariables: [] },
      ],
    });
    const reversed = compare({
      ...base(),
      before: [
        { namespace: 'z', message: 'z', text: '{{secret}}', declaredVariables: [] },
        ...base().before,
      ],
    });
    expect(first).toEqual(reversed);
    expect(JSON.stringify(first)).not.toContain('Bonjour');
    expect(JSON.stringify(first)).not.toContain('{{secret}}');
  });

  it('marks malformed syntax, formatters, nesting and ambiguous delimiters inconclusive', () => {
    for (const text of [
      '{{name',
      'name}}',
      '{{name, date}}',
      '{{outer {{inner}}}}',
      '{{name}} {{',
    ]) {
      expect(compare({ ...base(), before: [{ ...base().before[0]!, text }] })).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'unsupported-syntax' }],
      });
    }
    expect(
      compare({ ...base(), afterInterpolation: { prefix: '{{', suffix: ']]' } }),
    ).toMatchObject({ status: 'inconclusive' });
  });

  it('reports unpaired records and validates malformed or over-limit input', () => {
    expect(compare({ ...base(), after: [] }).diagnostics).toEqual([
      { code: 'unpaired-message', namespace: 'common', message: 'welcome', side: 'before' },
    ]);
    expect(() =>
      compare({ ...base(), before: [{ ...base().before[0]!, declaredVariables: ['bad name'] }] }),
    ).toThrow('invalid input');
    expect(() =>
      compare({
        ...base(),
        before: Array.from({ length: 5001 }, (_, i) => ({
          namespace: 'n',
          message: String(i),
          text: '',
          declaredVariables: [],
        })),
      }),
    ).toThrow('resource limit');
  });
});
