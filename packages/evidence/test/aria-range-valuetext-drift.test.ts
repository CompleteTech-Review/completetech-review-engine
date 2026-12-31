import { describe, expect, it } from 'vitest';
import { detectAriaRangeValueTextDrift } from '../src/aria-range-valuetext-drift.js';

const provenance = {
  status: 'executed' as const,
  tool: 'accessfirst-normalizer',
  toolVersion: '1.0.0',
};
const mappings = {
  version: 'accessfirst-aria-1',
  rules: [
    {
      tool: provenance.tool,
      toolVersion: provenance.toolVersion,
      rule: 'aria/range-valuetext',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const base = {
  documentId: 'doc-1',
  widgetId: 'volume',
  role: 'slider',
  locale: 'en-US',
  scale: 'volume-0-100',
  location: { path: 'src/player.tsx', line: 8 },
};
const labels = [
  {
    widgetId: 'volume',
    role: 'slider',
    locale: 'en-US',
    scale: 'volume-0-100',
    value: 20,
    label: '20 percent',
  },
  {
    widgetId: 'volume',
    role: 'slider',
    locale: 'en-US',
    scale: 'volume-0-100',
    value: 40,
    label: '40 percent',
  },
];
const run = (
  before: unknown,
  after: unknown,
  table: unknown = labels,
  extras: Record<string, unknown> = {},
) =>
  detectAriaRangeValueTextDrift({
    provenance,
    mappings,
    rule: 'aria/range-valuetext',
    before: before as never,
    after: after as never,
    labels: table as never,
    ...extras,
  });

describe('ARIA range value text drift', () => {
  it('finds newly stale value text when a declared slider value changes', () => {
    const result = run(
      [{ ...base, value: 20, valueText: '20 percent' }],
      [{ ...base, value: 40, valueText: '20 percent' }],
    );
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        widgetId: 'volume',
        previousValue: 20,
        value: 40,
        actualText: '20 percent',
        expectedText: '40 percent',
        mapping: 'mapped',
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('does not report corrected text or labels shared by distinct values', () => {
    expect(
      run(
        [{ ...base, value: 20, valueText: '20 percent' }],
        [{ ...base, value: 40, valueText: '40 percent' }],
      ).diagnostics,
    ).toEqual([]);
    const shared = labels.map((entry) => ({ ...entry, label: 'Automatic' }));
    expect(
      run(
        [{ ...base, value: 20, valueText: 'Automatic' }],
        [{ ...base, value: 40, valueText: 'Automatic' }],
        shared,
      ).diagnostics,
    ).toEqual([]);
  });

  it('treats equivalent numeric spellings as the same value and ignores absent optional text', () => {
    const fractional = [{ ...base, scale: 'fraction', value: 0.1, valueText: 'Low' }];
    const table = [
      {
        widgetId: 'volume',
        role: 'slider',
        locale: 'en-US',
        scale: 'fraction',
        value: '0.10',
        label: 'Low',
      },
    ];
    expect(
      run(fractional, [{ ...base, scale: 'fraction', value: '1e-1', valueText: 'Low' }], table)
        .diagnostics,
    ).toEqual([]);
    expect(
      run([{ ...base, value: 20, valueText: '20 percent' }], [{ ...base, value: 40 }]).diagnostics,
    ).toEqual([]);
  });

  it('leaves unknown mapping entries inconclusive and requires matching role, locale and scale', () => {
    expect(
      run(
        [{ ...base, value: 20, valueText: '20 percent' }],
        [{ ...base, value: 60, valueText: '20 percent' }],
      ).inconclusive,
    ).toBe(1);
    for (const change of [{ role: 'spinbutton' }, { locale: 'fr-FR' }, { scale: 'other-scale' }]) {
      expect(
        run(
          [{ ...base, value: 20, valueText: '20 percent' }],
          [{ ...base, ...change, value: 40, valueText: '20 percent' }],
        ).diagnostics,
      ).toEqual([]);
    }
  });

  it('checks independent widgets in one document and rejects duplicate widget identities', () => {
    const second = { ...base, widgetId: 'brightness', scale: 'brightness-0-100' };
    const table = [
      ...labels,
      ...labels.map((entry) => ({ ...entry, widgetId: 'brightness', scale: 'brightness-0-100' })),
    ];
    const result = run(
      [
        { ...base, value: 20, valueText: '20 percent' },
        { ...second, value: 20, valueText: '20 percent' },
      ],
      [
        { ...base, value: 40, valueText: '20 percent' },
        { ...second, value: 40, valueText: '20 percent' },
      ],
      table,
    );
    expect(result.diagnostics.map((item) => item.widgetId)).toEqual(['volume', 'brightness']);
    expect(() =>
      run(
        [
          { ...base, value: 20 },
          { ...base, value: 20 },
        ],
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() => run([], [], [labels[0], labels[0]])).toThrow('invalid normalized input');
  });

  it('rejects unbounded or malformed values and does not assign static evidence without a rule mapping', () => {
    expect(() => run([], [], labels, { before: Array(1001).fill(base) })).toThrow(
      'invalid normalized input',
    );
    const unmapped = { ...mappings, rules: [] };
    expect(
      run(
        [{ ...base, value: 20, valueText: '20 percent' }],
        [{ ...base, value: 40, valueText: '20 percent' }],
        labels,
        { mappings: unmapped },
      ).diagnostics,
    ).toEqual([]);
    expect(() => run([], [{ ...base, value: Number.NaN }])).toThrow('invalid normalized input');
  });
});
