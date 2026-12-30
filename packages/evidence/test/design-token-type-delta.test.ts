import { describe, expect, it } from 'vitest';
import {
  DESIGN_TOKEN_TYPE_DELTA_VERSION,
  compareDesignTokenTypes,
  type DesignTokenTypeDeltaInput,
} from '../src/design-token-type-delta.js';

const baseInput = (): DesignTokenTypeDeltaInput => ({
  before: {
    themes: [
      {
        name: 'light',
        file: 'themes/light.json',
        complete: true,
        tokens: [
          { key: 'surface', type: 'color' },
          { key: 'text', alias: 'ink' },
          { key: 'ink', alias: 'black' },
          { key: 'black', type: 'color' },
          { key: 'spacing', type: 'dimension' },
        ],
      },
      {
        name: 'dark',
        file: 'themes/dark.json',
        complete: true,
        tokens: [
          { key: 'surface', type: 'color' },
          { key: 'text', alias: 'ink' },
          { key: 'ink', type: 'color' },
        ],
      },
    ],
  },
  after: {
    themes: [
      {
        name: 'light',
        file: 'themes/light.json',
        complete: true,
        tokens: [
          { key: 'surface', type: 'dimension' },
          { key: 'text', alias: 'ink' },
          { key: 'ink', alias: 'black' },
          { key: 'black', type: 'string' },
          { key: 'spacing', type: 'dimension' },
        ],
      },
      {
        name: 'dark',
        file: 'themes/dark.json',
        complete: true,
        tokens: [
          { key: 'surface', type: 'color' },
          { key: 'text', alias: 'ink' },
          { key: 'ink', type: 'color' },
        ],
      },
    ],
  },
  usages: [
    { theme: 'light', file: 'src/card.css', line: 10, key: 'surface', expectedType: 'color' },
    { theme: 'light', file: 'src/card.css', line: 12, key: 'text', expectedType: 'color' },
    { theme: 'light', file: 'src/card.css', line: 14, key: 'spacing', expectedType: 'color' },
    { theme: 'dark', file: 'src/card.css', line: 10, key: 'surface', expectedType: 'color' },
    { theme: 'dark', file: 'src/card.css', line: 12, key: 'text', expectedType: 'color' },
  ],
});

describe('design token type delta', () => {
  it('reports newly introduced direct and aliased type mismatches and ignores unchanged mismatches', () => {
    const result = compareDesignTokenTypes(baseInput());
    expect(result.comparatorVersion).toBe(DESIGN_TOKEN_TYPE_DELTA_VERSION);
    expect(result.diagnostics).toEqual([
      {
        code: 'type-mismatch-introduced',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/card.css',
        line: 10,
        key: 'surface',
        beforeTerminalKey: 'surface',
        afterTerminalKey: 'surface',
        expectedType: 'color',
        beforeType: 'color',
        afterType: 'dimension',
      },
      {
        code: 'type-mismatch-introduced',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/card.css',
        line: 12,
        key: 'text',
        beforeTerminalKey: 'black',
        afterTerminalKey: 'black',
        expectedType: 'color',
        beforeType: 'color',
        afterType: 'string',
      },
    ]);
  });

  it('detects alias retargeting to a terminal token with a different type', () => {
    const result = compareDesignTokenTypes({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'border', alias: 'strokeColor' },
              { key: 'strokeColor', type: 'color' },
              { key: 'strokeWidth', type: 'dimension' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'border', alias: 'strokeWidth' },
              { key: 'strokeColor', type: 'color' },
              { key: 'strokeWidth', type: 'dimension' },
            ],
          },
        ],
      },
      usages: [
        { theme: 'light', file: 'src/btn.css', line: 5, key: 'border', expectedType: 'color' },
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'type-mismatch-introduced',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/btn.css',
        line: 5,
        key: 'border',
        beforeTerminalKey: 'strokeColor',
        afterTerminalKey: 'strokeWidth',
        expectedType: 'color',
        beforeType: 'color',
        afterType: 'dimension',
      },
    ]);
  });

  it('scopes identical token names strictly to each theme', () => {
    const input = baseInput();
    const result = compareDesignTokenTypes(input);
    expect(result.diagnostics.every((d) => d.theme === 'light')).toBe(true);
    expect(result.diagnostics.some((d) => d.theme === 'dark')).toBe(false);
  });

  it('ignores missing type information, incomplete themes, broken references and cycles', () => {
    const result = compareDesignTokenTypes({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'untypedBefore' },
              { key: 'untypedAfter', type: 'color' },
              { key: 'missingAfter', type: 'color' },
              { key: 'cycleAfter', type: 'color' },
              { key: 'brokenBefore', alias: 'absent' },
            ],
          },
          {
            name: 'partial',
            file: 'themes/partial.json',
            complete: false,
            tokens: [{ key: 'accent', type: 'color' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'untypedBefore', type: 'dimension' },
              { key: 'untypedAfter' },
              { key: 'missingAfter', alias: 'absent' },
              { key: 'cycleAfter', alias: 'cycleOther' },
              { key: 'cycleOther', alias: 'cycleAfter' },
              { key: 'brokenBefore', type: 'dimension' },
            ],
          },
          {
            name: 'partial',
            file: 'themes/partial.json',
            complete: false,
            tokens: [{ key: 'accent', type: 'dimension' }],
          },
        ],
      },
      usages: [
        {
          theme: 'light',
          file: 'src/a.css',
          line: 1,
          key: 'untypedBefore',
          expectedType: 'color',
        },
        { theme: 'light', file: 'src/a.css', line: 2, key: 'untypedAfter', expectedType: 'color' },
        { theme: 'light', file: 'src/a.css', line: 3, key: 'missingAfter', expectedType: 'color' },
        { theme: 'light', file: 'src/a.css', line: 4, key: 'cycleAfter', expectedType: 'color' },
        { theme: 'light', file: 'src/a.css', line: 5, key: 'brokenBefore', expectedType: 'color' },
        { theme: 'partial', file: 'src/a.css', line: 6, key: 'accent', expectedType: 'color' },
        { theme: 'unknown', file: 'src/a.css', line: 7, key: 'surface', expectedType: 'color' },
      ],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('uses terminal type rather than intermediate alias type', () => {
    const result = compareDesignTokenTypes({
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'fg', alias: 'ink', type: 'color' },
              { key: 'ink', type: 'color' },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [
              { key: 'fg', alias: 'ink', type: 'color' },
              { key: 'ink', type: 'dimension' },
            ],
          },
        ],
      },
      usages: [{ theme: 'light', file: 'src/a.css', line: 1, key: 'fg', expectedType: 'color' }],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'type-mismatch-introduced',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 1,
        key: 'fg',
        beforeTerminalKey: 'ink',
        afterTerminalKey: 'ink',
        expectedType: 'color',
        beforeType: 'color',
        afterType: 'dimension',
      },
    ]);
  });

  it('produces deterministic diagnostics without leaking token values or mutating input', () => {
    const raw = {
      before: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'surface', type: 'color', value: '#secret-before' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            file: 'themes/light.json',
            complete: true,
            tokens: [{ key: 'surface', type: 'dimension', value: '12px-secret-after' }],
          },
        ],
      },
      usages: [
        { theme: 'light', file: 'src/b.css', line: 2, key: 'surface', expectedType: 'color' },
        { theme: 'light', file: 'src/a.css', line: 1, key: 'surface', expectedType: 'color' },
        { theme: 'light', file: 'src/a.css', line: 1, key: 'surface', expectedType: 'color' },
      ],
    };
    const snapshot = structuredClone(raw);
    const result = compareDesignTokenTypes(raw as DesignTokenTypeDeltaInput);
    expect(result.diagnostics.map((d) => `${d.file}:${d.line}`)).toEqual([
      'src/a.css:1',
      'src/b.css:2',
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('#secret-before');
    expect(serialized).not.toContain('12px-secret-after');
    expect(raw).toEqual(snapshot);

    const reversed = compareDesignTokenTypes({
      before: { themes: [...raw.before.themes].reverse() },
      after: { themes: [...raw.after.themes].reverse() },
      usages: [...raw.usages].reverse(),
    } as DesignTokenTypeDeltaInput);
    expect(reversed).toEqual(result);
  });

  it('fails closed when alias traversal exceeds the resolution step bound', () => {
    const tokens = Array.from({ length: 1001 }, (_, i) =>
      i === 1000 ? { key: `k${i}`, type: 'color' } : { key: `k${i}`, alias: `k${i + 1}` },
    );
    const usages = Array.from({ length: 1000 }, (_, i) => ({
      theme: 't',
      file: 'view.css',
      line: i + 1,
      key: 'k0',
      expectedType: 'color',
    }));
    expect(() =>
      compareDesignTokenTypes({
        before: { themes: [{ name: 't', file: 'theme.json', complete: true, tokens }] },
        after: { themes: [{ name: 't', file: 'theme.json', complete: true, tokens }] },
        usages,
      }),
    ).toThrow('resource limit');
  });

  it('rejects malformed, conflicting, duplicate and oversized inputs', () => {
    const base = baseInput();
    expect(() =>
      compareDesignTokenTypes({
        ...base,
        before: { themes: [...base.before.themes, base.before.themes[0]!] },
      }),
    ).toThrow('duplicate theme');
    expect(() =>
      compareDesignTokenTypes({
        ...base,
        after: {
          themes: [
            {
              ...base.after.themes[0]!,
              tokens: [
                { key: 'surface', type: 'color' },
                { key: 'surface', type: 'dimension' },
              ],
            },
          ],
        },
      }),
    ).toThrow('duplicate token');
    expect(() =>
      compareDesignTokenTypes({
        ...base,
        usages: [
          { theme: 'light', file: 'src/a.css', line: 1, key: 'surface', expectedType: 'color' },
          { theme: 'light', file: 'src/a.css', line: 1, key: 'surface', expectedType: 'dimension' },
        ],
      }),
    ).toThrow('conflicting usage');
    expect(() =>
      compareDesignTokenTypes({
        ...base,
        usages: [
          { theme: 'light', file: 'src/a.css', line: 0, key: 'surface', expectedType: 'color' },
        ],
      }),
    ).toThrow('invalid line');
    expect(() =>
      compareDesignTokenTypes({
        ...base,
        usages: new Array(5001).fill(base.usages[0]),
      }),
    ).toThrow('invalid input');
    expect(() =>
      compareDesignTokenTypes({
        ...base,
        before: { themes: [{ ...base.before.themes[0]!, complete: 'yes' as never }] },
      }),
    ).toThrow('invalid theme');
  });
});
