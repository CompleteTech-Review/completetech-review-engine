import { describe, expect, it } from 'vitest';
import {
  THEME_FOCUS_RING_WIDTH_VERSION,
  compareThemeFocusRingWidths,
  type ThemeFocusRingWidthInput,
} from '../src/theme-focus-ring-width.js';

const baseInput = (): ThemeFocusRingWidthInput => ({
  before: {
    themes: [
      {
        name: 'light',
        file: 'themes/light.json',
        complete: true,
        tokens: [
          { key: 'focus.button', value: 2, unit: 'px' },
          { key: 'focus.positive', value: 0.125, unit: 'rem' },
          { key: 'focus.zero', value: 0, unit: 'px' },
          { key: 'focus.mid', alias: 'focus.positive' },
          { key: 'focus.ring', alias: 'focus.mid' },
          { key: 'focus.narrow', value: 2, unit: 'px' },
          { key: 'focus.restore', value: 0, unit: 'px' },
        ],
      },
      {
        name: 'dark',
        file: 'themes/dark.json',
        complete: true,
        tokens: [
          { key: 'focus.button', value: 2, unit: 'px' },
          { key: 'focus.ring', value: 2, unit: 'px' },
        ],
      },
    ],
  },
  after: {
    themes: [
      {
        name: 'light',
        file: 'themes/light-v2.json',
        complete: true,
        tokens: [
          { key: 'focus.button', value: 0, unit: 'px' },
          { key: 'focus.positive', value: 0.125, unit: 'rem' },
          { key: 'focus.zero', value: 0, unit: 'rem' },
          { key: 'focus.mid', alias: 'focus.zero' },
          { key: 'focus.ring', alias: 'focus.mid' },
          { key: 'focus.narrow', value: 1, unit: 'px' },
          { key: 'focus.restore', value: 2, unit: 'px' },
        ],
      },
      {
        name: 'dark',
        file: 'themes/dark-v2.json',
        complete: true,
        tokens: [
          { key: 'focus.button', value: 2, unit: 'px' },
          { key: 'focus.ring', value: 0, unit: 'em' },
        ],
      },
    ],
  },
  usages: [
    {
      component: 'Button',
      theme: 'light',
      file: 'src/button.css',
      line: 12,
      key: 'focus.button',
    },
    {
      component: 'Input',
      theme: 'light',
      file: 'src/input.css',
      line: 20,
      key: 'focus.ring',
    },
    {
      component: 'Link',
      theme: 'light',
      file: 'src/link.css',
      line: 8,
      key: 'focus.narrow',
    },
    {
      component: 'Banner',
      theme: 'light',
      file: 'src/banner.css',
      line: 4,
      key: 'focus.restore',
    },
    {
      component: 'Button',
      theme: 'dark',
      file: 'src/button.css',
      line: 12,
      key: 'focus.button',
    },
    {
      component: 'Card',
      theme: 'dark',
      file: 'src/card.css',
      line: 30,
      key: 'focus.ring',
    },
  ],
});

describe('theme focus ring width', () => {
  it('detects direct edits, intermediate alias retargeting, and alternate theme reductions with static_tool evidence', () => {
    const result = compareThemeFocusRingWidths(baseInput());
    expect(result.comparatorVersion).toBe(THEME_FOCUS_RING_WIDTH_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.unresolved).toEqual([]);
    expect(result.reductions).toEqual([
      {
        code: 'focus-ring-width-reduced-to-zero',
        component: 'Button',
        theme: 'light',
        afterTheme: 'light',
        file: 'src/button.css',
        line: 12,
        key: 'focus.button',
        before: {
          theme: 'light',
          themeFile: 'themes/light.json',
          terminalKey: 'focus.button',
          value: 2,
          unit: 'px',
        },
        after: {
          theme: 'light',
          themeFile: 'themes/light-v2.json',
          terminalKey: 'focus.button',
          value: 0,
          unit: 'px',
        },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'focus-ring-width-reduced-to-zero',
        component: 'Card',
        theme: 'dark',
        afterTheme: 'dark',
        file: 'src/card.css',
        line: 30,
        key: 'focus.ring',
        before: {
          theme: 'dark',
          themeFile: 'themes/dark.json',
          terminalKey: 'focus.ring',
          value: 2,
          unit: 'px',
        },
        after: {
          theme: 'dark',
          themeFile: 'themes/dark-v2.json',
          terminalKey: 'focus.ring',
          value: 0,
          unit: 'em',
        },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'focus-ring-width-reduced-to-zero',
        component: 'Input',
        theme: 'light',
        afterTheme: 'light',
        file: 'src/input.css',
        line: 20,
        key: 'focus.ring',
        before: {
          theme: 'light',
          themeFile: 'themes/light.json',
          terminalKey: 'focus.positive',
          value: 0.125,
          unit: 'rem',
        },
        after: {
          theme: 'light',
          themeFile: 'themes/light-v2.json',
          terminalKey: 'focus.zero',
          value: 0,
          unit: 'rem',
        },
        evidenceLevel: 'static_tool',
      },
    ]);

    const serialized = JSON.stringify(result).toLowerCase();
    expect(serialized).not.toContain('invisible');
    expect(serialized).not.toContain('wcag');
  });

  it('ignores zero-to-zero unit changes including negative zero', () => {
    const result = compareThemeFocusRingWidths({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'focus.pxToRem', value: 0, unit: 'px' },
              { key: 'focus.remToEm', value: -0, unit: 'rem' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light-v2.json',
            complete: true,
            tokens: [
              { key: 'focus.pxToRem', value: 0, unit: 'rem' },
              { key: 'focus.remToEm', value: 0, unit: 'em' },
            ],
          },
        ],
      },
      usages: [
        { component: 'Button', theme: 'light', file: 'src/a.css', line: 1, key: 'focus.pxToRem' },
        { component: 'Button', theme: 'light', file: 'src/a.css', line: 2, key: 'focus.remToEm' },
      ],
    });
    expect(result.reductions).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('reports every component usage site sharing the same reduced token', () => {
    const result = compareThemeFocusRingWidths({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'focus.shared', alias: 'focus.base' },
              { key: 'focus.base', value: 2, unit: 'px' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light-v2.json',
            complete: true,
            tokens: [
              { key: 'focus.shared', alias: 'focus.base' },
              { key: 'focus.base', value: 0, unit: 'px' },
            ],
          },
        ],
      },
      usages: [
        {
          component: 'Dialog',
          theme: 'light',
          file: 'src/dialog.css',
          line: 18,
          key: 'focus.shared',
        },
        {
          component: 'Button',
          theme: 'light',
          file: 'src/button.css',
          line: 9,
          key: 'focus.shared',
        },
      ],
    });
    expect(result.unresolved).toEqual([]);
    expect(result.reductions).toHaveLength(2);
    expect(result.reductions.map((entry) => [entry.component, entry.file, entry.line])).toEqual([
      ['Button', 'src/button.css', 9],
      ['Dialog', 'src/dialog.css', 18],
    ]);
    for (const entry of result.reductions) {
      expect(entry.before.terminalKey).toBe('focus.base');
      expect(entry.after.terminalKey).toBe('focus.base');
    }
  });

  it('scopes alias resolution strictly per named theme and supports afterTheme comparisons', () => {
    const result = compareThemeFocusRingWidths({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'focus.outline', value: 2, unit: 'px' }],
          },
          {
            name: 'high-contrast',
            file: 'themes/high-contrast.json',
            complete: true,
            tokens: [{ key: 'focus.outline', value: 0, unit: 'px' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'focus.outline', value: 2, unit: 'px' }],
          },
          {
            name: 'high-contrast',
            file: 'themes/high-contrast.json',
            complete: true,
            tokens: [{ key: 'focus.outline', value: 0, unit: 'px' }],
          },
        ],
      },
      usages: [
        { component: 'Button', theme: 'light', file: 'src/a.css', line: 1, key: 'focus.outline' },
        {
          component: 'Button',
          theme: 'light',
          afterTheme: 'high-contrast',
          file: 'src/a.css',
          line: 2,
          key: 'focus.outline',
        },
      ],
    });
    expect(result.unresolved).toEqual([]);
    expect(result.reductions).toEqual([
      {
        code: 'focus-ring-width-reduced-to-zero',
        component: 'Button',
        theme: 'light',
        afterTheme: 'high-contrast',
        file: 'src/a.css',
        line: 2,
        key: 'focus.outline',
        before: {
          theme: 'light',
          themeFile: 'themes/light.json',
          terminalKey: 'focus.outline',
          value: 2,
          unit: 'px',
        },
        after: {
          theme: 'high-contrast',
          themeFile: 'themes/high-contrast.json',
          terminalKey: 'focus.outline',
          value: 0,
          unit: 'px',
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps cycles, missing tokens, incomplete themes, invalid widths and unsupported units distinct from zero', () => {
    const result = compareThemeFocusRingWidths({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'cycle', value: 2, unit: 'px' },
              { key: 'missing', value: 2, unit: 'px' },
              { key: 'unsupported', value: 2, unit: 'px' },
              { key: 'uppercaseUnit', value: 2, unit: 'px' },
              { key: 'noValue', unit: 'px' },
              { key: 'noUnit', value: 2 },
              { key: 'negative', value: 2, unit: 'px' },
            ],
          },
          {
            name: 'partial',
            file: 'themes/partial.json',
            complete: false,
            tokens: [{ key: 'maybe', value: 2, unit: 'px' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light-v2.json',
            complete: true,
            tokens: [
              { key: 'cycle', alias: 'cycleB' },
              { key: 'cycleB', alias: 'cycle' },
              { key: 'missing', alias: 'ghost' },
              { key: 'unsupported', value: 0, unit: 'vw' },
              { key: 'uppercaseUnit', value: 0, unit: 'PX' },
              { key: 'noValue', unit: 'px' },
              { key: 'noUnit', value: 0 },
              { key: 'negative', value: -1, unit: 'px' },
            ],
          },
          {
            name: 'partial',
            file: 'themes/partial-v2.json',
            complete: false,
            tokens: [{ key: 'maybe', value: 0, unit: 'px' }],
          },
        ],
      },
      usages: [
        { component: 'A', theme: 'light', file: 'src/a.css', line: 1, key: 'cycle' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 2, key: 'missing' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 3, key: 'unsupported' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 4, key: 'uppercaseUnit' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 5, key: 'noValue' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 6, key: 'noUnit' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 7, key: 'negative' },
        { component: 'A', theme: 'partial', file: 'src/a.css', line: 8, key: 'maybe' },
        { component: 'A', theme: 'partial', file: 'src/a.css', line: 9, key: 'unlisted' },
        { component: 'A', theme: 'absent', file: 'src/a.css', line: 10, key: 'any' },
      ],
    });
    expect(result.reductions).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        code: 'unknown-theme',
        side: 'before',
        component: 'A',
        theme: 'absent',
        file: 'src/a.css',
        line: 10,
        key: 'any',
      },
      {
        code: 'unknown-theme',
        side: 'after',
        component: 'A',
        theme: 'absent',
        file: 'src/a.css',
        line: 10,
        key: 'any',
      },
      {
        code: 'alias-cycle',
        side: 'after',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 1,
        key: 'cycle',
        reference: 'cycle',
      },
      {
        code: 'missing-reference',
        side: 'after',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 2,
        key: 'missing',
        reference: 'ghost',
      },
      {
        code: 'unsupported-unit',
        side: 'after',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 3,
        key: 'unsupported',
        reference: 'unsupported',
        unit: 'vw',
      },
      {
        code: 'unsupported-unit',
        side: 'after',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 4,
        key: 'uppercaseUnit',
        reference: 'uppercaseUnit',
        unit: 'PX',
      },
      {
        code: 'missing-value',
        side: 'before',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 5,
        key: 'noValue',
        reference: 'noValue',
      },
      {
        code: 'missing-value',
        side: 'after',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 5,
        key: 'noValue',
        reference: 'noValue',
      },
      {
        code: 'missing-unit',
        side: 'before',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 6,
        key: 'noUnit',
        reference: 'noUnit',
      },
      {
        code: 'missing-unit',
        side: 'after',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 6,
        key: 'noUnit',
        reference: 'noUnit',
      },
      {
        code: 'invalid-width',
        side: 'after',
        component: 'A',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 7,
        key: 'negative',
        reference: 'negative',
      },
      {
        code: 'incomplete-theme',
        side: 'before',
        component: 'A',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/a.css',
        line: 8,
        key: 'maybe',
        reference: 'maybe',
      },
      {
        code: 'incomplete-theme',
        side: 'after',
        component: 'A',
        theme: 'partial',
        themeFile: 'themes/partial-v2.json',
        file: 'src/a.css',
        line: 8,
        key: 'maybe',
        reference: 'maybe',
      },
      {
        code: 'unknown-reference',
        side: 'before',
        component: 'A',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/a.css',
        line: 9,
        key: 'unlisted',
        reference: 'unlisted',
      },
      {
        code: 'unknown-reference',
        side: 'after',
        component: 'A',
        theme: 'partial',
        themeFile: 'themes/partial-v2.json',
        file: 'src/a.css',
        line: 9,
        key: 'unlisted',
        reference: 'unlisted',
      },
    ]);
  });

  it('produces deterministic deduplicated output without mutating input or leaking extra fields', () => {
    const raw = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'ring', value: 2, unit: 'px', note: 'secret-before' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light-v2.json',
            complete: true,
            tokens: [{ key: 'ring', value: 0, unit: 'px', note: 'secret-after' }],
          },
        ],
      },
      usages: [
        { component: 'B', theme: 'light', file: 'src/b.css', line: 2, key: 'ring' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 1, key: 'ring' },
        { component: 'A', theme: 'light', file: 'src/a.css', line: 1, key: 'ring' },
      ],
    };
    const snapshot = structuredClone(raw);
    const result = compareThemeFocusRingWidths(raw as ThemeFocusRingWidthInput);
    expect(result.reductions.map((d) => `${d.component}:${d.file}:${d.line}`)).toEqual([
      'A:src/a.css:1',
      'B:src/b.css:2',
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-before');
    expect(serialized).not.toContain('secret-after');
    expect(raw).toEqual(snapshot);

    const reversed = compareThemeFocusRingWidths({
      before: { themes: [...raw.before.themes].reverse() },
      after: { themes: [...raw.after.themes].reverse() },
      usages: [...raw.usages].reverse(),
    } as ThemeFocusRingWidthInput);
    expect(reversed).toEqual(result);
  });

  it('fails closed when alias traversal exceeds the resolution step bound', () => {
    const tokens = Array.from({ length: 1001 }, (_, i) =>
      i === 1000 ? { key: `k${i}`, value: 2, unit: 'px' } : { key: `k${i}`, alias: `k${i + 1}` },
    );
    const usages = Array.from({ length: 1000 }, (_, i) => ({
      component: 'Button',
      theme: 't',
      file: 'view.css',
      line: i + 1,
      key: 'k0',
    }));
    expect(() =>
      compareThemeFocusRingWidths({
        before: { themes: [{ name: 't', file: 'theme.json', complete: true, tokens }] },
        after: { themes: [{ name: 't', file: 'theme.json', complete: true, tokens }] },
        usages,
      }),
    ).toThrow('resource limit');
  });

  it('rejects malformed, duplicate, ambiguous and oversized inputs', () => {
    const base = baseInput();
    expect(() =>
      compareThemeFocusRingWidths({
        ...base,
        before: { themes: [...base.before.themes, base.before.themes[0]!] },
      }),
    ).toThrow('duplicate theme');
    expect(() =>
      compareThemeFocusRingWidths({
        ...base,
        after: {
          themes: [
            {
              ...base.after.themes[0]!,
              tokens: [
                { key: 'focus.button', value: 2, unit: 'px' },
                { key: 'focus.button', value: 0, unit: 'px' },
              ],
            },
          ],
        },
      }),
    ).toThrow('duplicate token');
    expect(() =>
      compareThemeFocusRingWidths({
        ...base,
        after: {
          themes: [
            {
              ...base.after.themes[0]!,
              tokens: [{ key: 'focus.button', alias: 'focus.zero', value: 0, unit: 'px' }],
            },
          ],
        },
      }),
    ).toThrow('ambiguous token');
    expect(() =>
      compareThemeFocusRingWidths({
        ...base,
        usages: [
          { component: 'Button', theme: 'light', file: 'src/a.css', line: 0, key: 'focus.button' },
        ],
      }),
    ).toThrow('invalid line');
    expect(() =>
      compareThemeFocusRingWidths({
        ...base,
        after: {
          themes: [
            {
              ...base.after.themes[0]!,
              tokens: [{ key: 'focus.button', value: Number.NaN, unit: 'px' }],
            },
          ],
        },
      }),
    ).toThrow('invalid width');
    expect(() =>
      compareThemeFocusRingWidths({
        ...base,
        usages: new Array(5001).fill(base.usages[0]),
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareThemeFocusRingWidths({
        ...base,
        before: { themes: [{ ...base.before.themes[0]!, complete: 'yes' as never }] },
      }),
    ).toThrow('invalid theme');
  });
});
