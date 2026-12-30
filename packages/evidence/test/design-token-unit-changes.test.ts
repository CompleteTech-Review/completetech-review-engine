import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_UNIT_CHANGES_VERSION,
  compareDesignTokenUnits,
  type DesignTokenUnitChangesInput,
} from '../src/design-token-unit-changes.js';

const baseInput = (): DesignTokenUnitChangesInput => ({
  before: {
    themes: [
      {
        name: 'light',
        file: 'themes/light.json',
        complete: true,
        tokens: [
          { key: 'space.card', type: 'dimension', unit: 'px' },
          { key: 'space.alias', alias: 'space.inner' },
          { key: 'space.inner', alias: 'space.base' },
          { key: 'space.base', type: 'dimension', unit: 'rem' },
          { key: 'space.stable', type: 'dimension', unit: 'px' },
        ],
      },
      {
        name: 'dark',
        file: 'themes/dark.json',
        complete: true,
        tokens: [
          { key: 'space.card', type: 'dimension', unit: 'px' },
          { key: 'space.alias', alias: 'space.base' },
          { key: 'space.base', type: 'dimension', unit: 'px' },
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
          { key: 'space.card', type: 'dimension', unit: 'rem' },
          { key: 'space.alias', alias: 'space.inner' },
          { key: 'space.inner', alias: 'space.base' },
          { key: 'space.base', type: 'dimension', unit: 'em' },
          { key: 'space.stable', type: 'dimension', unit: 'px' },
        ],
      },
      {
        name: 'dark',
        file: 'themes/dark-v2.json',
        complete: true,
        tokens: [
          { key: 'space.card', type: 'dimension', unit: 'px' },
          { key: 'space.alias', alias: 'space.base' },
          { key: 'space.base', type: 'dimension', unit: 'px' },
        ],
      },
    ],
  },
  usages: [
    { theme: 'light', file: 'src/card.css', line: 10, key: 'space.card' },
    { theme: 'light', file: 'src/card.css', line: 12, key: 'space.alias' },
    { theme: 'light', file: 'src/card.css', line: 14, key: 'space.stable' },
    { theme: 'dark', file: 'src/card.css', line: 10, key: 'space.card' },
    { theme: 'dark', file: 'src/card.css', line: 12, key: 'space.alias' },
  ],
});

describe('design token unit changes', () => {
  it('detects direct and aliased dimension unit changes and retains both source definitions', () => {
    const result = compareDesignTokenUnits(baseInput());
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_UNIT_CHANGES_VERSION);
    expect(result.unresolved).toEqual([]);
    expect(result.changes).toEqual([
      {
        code: 'dimension-unit-changed',
        theme: 'light',
        file: 'src/card.css',
        line: 10,
        key: 'space.card',
        before: {
          theme: 'light',
          themeFile: 'themes/light.json',
          terminalKey: 'space.card',
          type: 'dimension',
          unit: 'px',
        },
        after: {
          theme: 'light',
          themeFile: 'themes/light-v2.json',
          terminalKey: 'space.card',
          type: 'dimension',
          unit: 'rem',
        },
      },
      {
        code: 'dimension-unit-changed',
        theme: 'light',
        file: 'src/card.css',
        line: 12,
        key: 'space.alias',
        before: {
          theme: 'light',
          themeFile: 'themes/light.json',
          terminalKey: 'space.base',
          type: 'dimension',
          unit: 'rem',
        },
        after: {
          theme: 'light',
          themeFile: 'themes/light-v2.json',
          terminalKey: 'space.base',
          type: 'dimension',
          unit: 'em',
        },
      },
    ]);
  });

  it('scopes identical token keys strictly to each theme and supports comparing two themes', () => {
    const result = compareDesignTokenUnits({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'padding', type: 'dimension', unit: 'px' }],
          },
          {
            name: 'dark',
            file: 'themes/dark.json',
            complete: true,
            tokens: [{ key: 'padding', type: 'dimension', unit: 'rem' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'padding', type: 'dimension', unit: 'px' }],
          },
          {
            name: 'dark',
            file: 'themes/dark.json',
            complete: true,
            tokens: [{ key: 'padding', type: 'dimension', unit: 'rem' }],
          },
        ],
      },
      usages: [
        { theme: 'light', file: 'src/a.css', line: 1, key: 'padding' },
        { theme: 'dark', file: 'src/a.css', line: 2, key: 'padding' },
        { theme: 'light', afterTheme: 'dark', file: 'src/a.css', line: 3, key: 'padding' },
      ],
    });
    expect(result.unresolved).toEqual([]);
    expect(result.changes).toEqual([
      {
        code: 'dimension-unit-changed',
        theme: 'light',
        file: 'src/a.css',
        line: 3,
        key: 'padding',
        before: {
          theme: 'light',
          themeFile: 'themes/light.json',
          terminalKey: 'padding',
          type: 'dimension',
          unit: 'px',
        },
        after: {
          theme: 'dark',
          themeFile: 'themes/dark.json',
          terminalKey: 'padding',
          type: 'dimension',
          unit: 'rem',
        },
      },
    ]);
  });

  it('ignores intermediate alias type/unit and resolves only terminal definitions', () => {
    const result = compareDesignTokenUnits({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'gap', alias: 'gap.base', type: 'dimension', unit: 'px' },
              { key: 'gap.base', type: 'dimension', unit: 'px' },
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
              { key: 'gap', alias: 'gap.base', type: 'dimension', unit: 'px' },
              { key: 'gap.base', type: 'dimension', unit: 'rem' },
            ],
          },
        ],
      },
      usages: [{ theme: 'light', file: 'src/grid.css', line: 8, key: 'gap' }],
    });
    expect(result.unresolved).toEqual([]);
    expect(result.changes).toEqual([
      {
        code: 'dimension-unit-changed',
        theme: 'light',
        file: 'src/grid.css',
        line: 8,
        key: 'gap',
        before: {
          theme: 'light',
          themeFile: 'themes/light.json',
          terminalKey: 'gap.base',
          type: 'dimension',
          unit: 'px',
        },
        after: {
          theme: 'light',
          themeFile: 'themes/light-v2.json',
          terminalKey: 'gap.base',
          type: 'dimension',
          unit: 'rem',
        },
      },
    ]);
  });

  it('does not report a unit change when numeric values change with stable units', () => {
    const raw = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'space.md', type: 'dimension', unit: 'px', value: 16 }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light-v2.json',
            complete: true,
            tokens: [{ key: 'space.md', type: 'dimension', unit: 'px', value: 24 }],
          },
        ],
      },
      usages: [{ theme: 'light', file: 'src/card.css', line: 5, key: 'space.md' }],
    };
    const result = compareDesignTokenUnits(raw as DesignTokenUnitChangesInput);
    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it('keeps unresolved references, cycles, incomplete inventories, non-dimension types and absent units separate', () => {
    const result = compareDesignTokenUnits({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'missingAfter', type: 'dimension', unit: 'px' },
              { key: 'cycleAfter', type: 'dimension', unit: 'px' },
              { key: 'absentUnit', type: 'dimension' },
              { key: 'noType', unit: 'px' },
              { key: 'colorToken', type: 'color', unit: 'hex' },
            ],
          },
          {
            name: 'partial',
            file: 'themes/partial.json',
            complete: false,
            tokens: [{ key: 'maybe', type: 'dimension', unit: 'px' }],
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
              { key: 'missingAfter', alias: 'ghost' },
              { key: 'cycleAfter', alias: 'cycleB' },
              { key: 'cycleB', alias: 'cycleAfter' },
              { key: 'absentUnit', type: 'dimension', unit: 'rem' },
              { key: 'noType', type: 'dimension', unit: 'rem' },
              { key: 'colorToken', type: 'color', unit: 'rgb' },
            ],
          },
          {
            name: 'partial',
            file: 'themes/partial-v2.json',
            complete: false,
            tokens: [{ key: 'maybe', type: 'dimension', unit: 'rem' }],
          },
        ],
      },
      usages: [
        { theme: 'light', file: 'src/a.css', line: 1, key: 'missingAfter' },
        { theme: 'light', file: 'src/a.css', line: 2, key: 'cycleAfter' },
        { theme: 'light', file: 'src/a.css', line: 3, key: 'absentUnit' },
        { theme: 'light', file: 'src/a.css', line: 4, key: 'noType' },
        { theme: 'light', file: 'src/a.css', line: 5, key: 'colorToken' },
        { theme: 'partial', file: 'src/a.css', line: 6, key: 'maybe' },
        { theme: 'partial', file: 'src/a.css', line: 7, key: 'unlisted' },
        { theme: 'missing', file: 'src/a.css', line: 8, key: 'any' },
      ],
    });
    expect(result.changes).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        code: 'missing-reference',
        side: 'after',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 1,
        key: 'missingAfter',
        reference: 'ghost',
      },
      {
        code: 'alias-cycle',
        side: 'after',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 2,
        key: 'cycleAfter',
        reference: 'cycleAfter',
      },
      {
        code: 'missing-unit',
        side: 'before',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 3,
        key: 'absentUnit',
        reference: 'absentUnit',
      },
      {
        code: 'missing-type',
        side: 'before',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 4,
        key: 'noType',
        reference: 'noType',
      },
      {
        code: 'non-dimension-type',
        side: 'before',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 5,
        key: 'colorToken',
        reference: 'colorToken',
      },
      {
        code: 'non-dimension-type',
        side: 'after',
        theme: 'light',
        themeFile: 'themes/light-v2.json',
        file: 'src/a.css',
        line: 5,
        key: 'colorToken',
        reference: 'colorToken',
      },
      {
        code: 'unknown-theme',
        side: 'before',
        theme: 'missing',
        file: 'src/a.css',
        line: 8,
        key: 'any',
      },
      {
        code: 'unknown-theme',
        side: 'after',
        theme: 'missing',
        file: 'src/a.css',
        line: 8,
        key: 'any',
      },
      {
        code: 'incomplete-theme',
        side: 'before',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/a.css',
        line: 6,
        key: 'maybe',
        reference: 'maybe',
      },
      {
        code: 'incomplete-theme',
        side: 'after',
        theme: 'partial',
        themeFile: 'themes/partial-v2.json',
        file: 'src/a.css',
        line: 6,
        key: 'maybe',
        reference: 'maybe',
      },
      {
        code: 'unknown-reference',
        side: 'before',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/a.css',
        line: 7,
        key: 'unlisted',
        reference: 'unlisted',
      },
      {
        code: 'unknown-reference',
        side: 'after',
        theme: 'partial',
        themeFile: 'themes/partial-v2.json',
        file: 'src/a.css',
        line: 7,
        key: 'unlisted',
        reference: 'unlisted',
      },
    ]);
  });

  it('produces deterministic output without leaking raw values or mutating input', () => {
    const raw = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'space', type: 'dimension', unit: 'px', value: '16px-secret-before' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light-v2.json',
            complete: true,
            tokens: [{ key: 'space', type: 'dimension', unit: 'rem', value: '1rem-secret-after' }],
          },
        ],
      },
      usages: [
        { theme: 'light', file: 'src/b.css', line: 2, key: 'space' },
        { theme: 'light', file: 'src/a.css', line: 1, key: 'space' },
        { theme: 'light', file: 'src/a.css', line: 1, key: 'space' },
      ],
    };
    const snapshot = structuredClone(raw);
    const result = compareDesignTokenUnits(raw as DesignTokenUnitChangesInput);
    expect(result.changes.map((d) => `${d.file}:${d.line}`)).toEqual([
      'src/a.css:1',
      'src/b.css:2',
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('16px-secret-before');
    expect(serialized).not.toContain('1rem-secret-after');
    expect(raw).toEqual(snapshot);

    const reversed = compareDesignTokenUnits({
      before: { themes: [...raw.before.themes].reverse() },
      after: { themes: [...raw.after.themes].reverse() },
      usages: [...raw.usages].reverse(),
    } as DesignTokenUnitChangesInput);
    expect(reversed).toEqual(result);
  });

  it('fails closed when alias traversal exceeds the resolution step bound', () => {
    const tokens = Array.from({ length: 1001 }, (_, i) =>
      i === 1000
        ? { key: `k${i}`, type: 'dimension', unit: 'px' }
        : { key: `k${i}`, alias: `k${i + 1}` },
    );
    const usages = Array.from({ length: 1000 }, (_, i) => ({
      theme: 't',
      file: 'view.css',
      line: i + 1,
      key: 'k0',
    }));
    expect(() =>
      compareDesignTokenUnits({
        before: { themes: [{ name: 't', file: 'theme.json', complete: true, tokens }] },
        after: { themes: [{ name: 't', file: 'theme.json', complete: true, tokens }] },
        usages,
      }),
    ).toThrow('resource limit');
  });

  it('rejects malformed, duplicate and oversized inputs', () => {
    const base = baseInput();
    expect(() =>
      compareDesignTokenUnits({
        ...base,
        before: { themes: [...base.before.themes, base.before.themes[0]!] },
      }),
    ).toThrow('duplicate theme');
    expect(() =>
      compareDesignTokenUnits({
        ...base,
        after: {
          themes: [
            {
              ...base.after.themes[0]!,
              tokens: [
                { key: 'space.card', type: 'dimension', unit: 'px' },
                { key: 'space.card', type: 'dimension', unit: 'rem' },
              ],
            },
          ],
        },
      }),
    ).toThrow('duplicate token');
    expect(() =>
      compareDesignTokenUnits({
        ...base,
        usages: [{ theme: 'light', file: 'src/a.css', line: 0, key: 'space.card' }],
      }),
    ).toThrow('invalid line');
    expect(() =>
      compareDesignTokenUnits({
        ...base,
        usages: new Array(5001).fill(base.usages[0]),
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareDesignTokenUnits({
        ...base,
        before: { themes: [{ ...base.before.themes[0]!, complete: 'yes' as never }] },
      }),
    ).toThrow('invalid theme');
  });
});
