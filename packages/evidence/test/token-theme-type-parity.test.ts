import { describe, expect, it } from 'vitest';
import {
  TOKEN_THEME_TYPE_PARITY_VERSION,
  validateTokenThemeTypeParity,
  type TokenThemeTypeParityInput,
} from '../src/token-theme-type-parity.js';

const baseInput = (): TokenThemeTypeParityInput => ({
  referenceTheme: 'light',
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
        { key: 'gap', type: 'dimension' },
        { key: 'unreferenced', type: 'color' },
      ],
    },
    {
      name: 'dark',
      file: 'themes/dark.json',
      complete: true,
      tokens: [
        { key: 'surface', type: 'dimension' },
        { key: 'text', alias: 'fg' },
        { key: 'fg', type: 'color' },
        { key: 'gap', type: 'color' },
        { key: 'unreferenced', type: 'dimension' },
      ],
    },
    {
      name: 'high-contrast',
      file: 'themes/hc.json',
      complete: true,
      tokens: [
        { key: 'surface', type: 'color' },
        { key: 'text', alias: 'ink' },
        { key: 'ink', type: 'color' },
        { key: 'gap', type: 'dimension' },
        { key: 'unreferenced', alias: 'missing-never-used' },
      ],
    },
  ],
  usages: [
    { file: 'src/card.css', line: 10, key: 'surface' },
    { file: 'src/card.css', line: 12, key: 'text' },
    { file: 'src/card.css', line: 14, key: 'gap' },
  ],
});

describe('token theme type parity', () => {
  it('detects incompatible color and dimension endpoints while ignoring matching and unreferenced tokens', () => {
    const result = validateTokenThemeTypeParity(baseInput());
    expect(result.validatorVersion).toBe(TOKEN_THEME_TYPE_PARITY_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.visualTestingClaimed).toBe(false);
    expect(result.referenceTheme).toBe('light');
    expect(result.diagnostics).toEqual([
      {
        code: 'type-mismatch',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'dark',
        themeFile: 'themes/dark.json',
        file: 'src/card.css',
        line: 10,
        key: 'surface',
        referenceTerminalKey: 'surface',
        terminalKey: 'surface',
        referenceType: 'color',
        actualType: 'dimension',
      },
      {
        code: 'type-mismatch',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'dark',
        themeFile: 'themes/dark.json',
        file: 'src/card.css',
        line: 14,
        key: 'gap',
        referenceTerminalKey: 'gap',
        terminalKey: 'gap',
        referenceType: 'dimension',
        actualType: 'color',
      },
    ]);
  });

  it('handles direct and inherited types, including intermediate alias types', () => {
    const result = validateTokenThemeTypeParity({
      referenceTheme: 'light',
      themes: [
        {
          name: 'light',
          file: 'themes/light.json',
          complete: true,
          tokens: [
            { key: 'fg', alias: 'ink', type: 'dimension' },
            { key: 'ink', type: 'color' },
          ],
        },
        {
          name: 'dark',
          file: 'themes/dark.json',
          complete: true,
          tokens: [
            { key: 'fg', alias: 'ink', type: 'color' },
            { key: 'ink', type: 'dimension' },
          ],
        },
      ],
      usages: [{ file: 'src/a.css', line: 1, key: 'fg' }],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'type-mismatch',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'dark',
        themeFile: 'themes/dark.json',
        file: 'src/a.css',
        line: 1,
        key: 'fg',
        referenceTerminalKey: 'ink',
        terminalKey: 'ink',
        referenceType: 'color',
        actualType: 'dimension',
      },
    ]);
  });

  it('supports two aliases reaching one shared token', () => {
    const input: TokenThemeTypeParityInput = {
      referenceTheme: 'light',
      themes: [
        {
          name: 'light',
          file: 'themes/light.json',
          complete: true,
          tokens: [
            { key: 'primary', alias: 'shared' },
            { key: 'secondary', alias: 'shared' },
            { key: 'shared', type: 'color' },
          ],
        },
        {
          name: 'dark',
          file: 'themes/dark.json',
          complete: true,
          tokens: [
            { key: 'primary', alias: 'shared' },
            { key: 'secondary', alias: 'shared' },
            { key: 'shared', type: 'dimension' },
          ],
        },
      ],
      usages: [
        { file: 'src/btn.css', line: 3, key: 'primary' },
        { file: 'src/btn.css', line: 9, key: 'secondary' },
      ],
    };
    const result = validateTokenThemeTypeParity(input);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.map((d) => ({ line: d.line, key: d.key }))).toEqual([
      { line: 3, key: 'primary' },
      { line: 9, key: 'secondary' },
    ]);
    expect(result.diagnostics.every((d) => d.terminalKey === 'shared')).toBe(true);
    expect(result.diagnostics.every((d) => d.referenceTerminalKey === 'shared')).toBe(true);
  });

  it('treats missing type declarations, missing themes, cycles and unresolved aliases as unknown', () => {
    const result = validateTokenThemeTypeParity({
      referenceTheme: 'light',
      themes: [
        {
          name: 'light',
          file: 'themes/light.json',
          complete: true,
          tokens: [
            { key: 'noType' },
            { key: 'good', type: 'color' },
            { key: 'cycleRef', alias: 'cycleOther' },
            { key: 'cycleOther', alias: 'cycleRef' },
            { key: 'unresolved', alias: 'absent' },
          ],
        },
        {
          name: 'dark',
          file: 'themes/dark.json',
          complete: true,
          tokens: [
            { key: 'noType', type: 'color' },
            { key: 'good' },
            { key: 'cycleRef', type: 'color' },
            { key: 'unresolved', type: 'color' },
          ],
        },
        {
          name: 'partial',
          file: 'themes/partial.json',
          complete: false,
          tokens: [
            { key: 'noType', type: 'color' },
            { key: 'good', alias: 'absentInPartial' },
            { key: 'cycleRef', alias: 'loopA' },
            { key: 'loopA', alias: 'cycleRef' },
            { key: 'unresolved', type: 'color' },
          ],
        },
      ],
      usages: [
        { file: 'src/a.css', line: 1, key: 'noType' },
        { file: 'src/a.css', line: 2, key: 'good' },
        { file: 'src/a.css', line: 3, key: 'cycleRef' },
        { file: 'src/a.css', line: 4, key: 'unresolved' },
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 1,
        key: 'noType',
        terminalKey: 'noType',
        reason: 'missing-type',
      },
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'dark',
        themeFile: 'themes/dark.json',
        file: 'src/a.css',
        line: 2,
        key: 'good',
        terminalKey: 'good',
        reason: 'missing-type',
      },
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/a.css',
        line: 2,
        key: 'good',
        reference: 'absentInPartial',
        reason: 'unknown-reference',
      },
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 3,
        key: 'cycleRef',
        reference: 'cycleRef',
        reason: 'alias-cycle',
      },
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'partial',
        themeFile: 'themes/partial.json',
        file: 'src/a.css',
        line: 3,
        key: 'cycleRef',
        reference: 'cycleRef',
        reason: 'alias-cycle',
      },
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'light',
        referenceThemeFile: 'themes/light.json',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 4,
        key: 'unresolved',
        reference: 'absent',
        reason: 'missing-reference',
      },
    ]);
  });

  it('reports missing reference theme as unknown parity for each deduplicated usage', () => {
    const result = validateTokenThemeTypeParity({
      referenceTheme: 'brand-default',
      themes: [
        {
          name: 'dark',
          file: 'themes/dark.json',
          complete: true,
          tokens: [{ key: 'surface', type: 'color' }],
        },
      ],
      usages: [
        { file: 'src/b.css', line: 2, key: 'surface' },
        { file: 'src/a.css', line: 1, key: 'surface' },
        { file: 'src/a.css', line: 1, key: 'surface' },
      ],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'brand-default',
        theme: 'brand-default',
        file: 'src/a.css',
        line: 1,
        key: 'surface',
        reason: 'missing-reference-theme',
      },
      {
        code: 'unknown-parity',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        referenceTheme: 'brand-default',
        theme: 'brand-default',
        file: 'src/b.css',
        line: 2,
        key: 'surface',
        reason: 'missing-reference-theme',
      },
    ]);
  });

  it('produces identical diagnostics across input permutations without mutating input or leaking values', () => {
    const raw = {
      referenceTheme: 'light',
      themes: [
        {
          name: 'light',
          file: 'themes/light.json',
          complete: true,
          tokens: [
            { key: 'surface', type: 'color', value: '#secret-light' },
            { key: 'gap', type: 'dimension', value: '8px-secret' },
          ],
        },
        {
          name: 'dark',
          file: 'themes/dark.json',
          complete: true,
          tokens: [
            { key: 'surface', type: 'dimension', value: '4px-secret' },
            { key: 'gap', type: 'color', value: '#secret-dark' },
          ],
        },
      ],
      usages: [
        { file: 'src/b.css', line: 5, key: 'gap' },
        { file: 'src/a.css', line: 1, key: 'surface' },
        { file: 'src/a.css', line: 1, key: 'surface' },
      ],
    };
    const snapshot = structuredClone(raw);
    const result = validateTokenThemeTypeParity(raw as TokenThemeTypeParityInput);
    const permuted = validateTokenThemeTypeParity({
      referenceTheme: raw.referenceTheme,
      themes: [...raw.themes]
        .reverse()
        .map((theme) => ({ ...theme, tokens: [...theme.tokens].reverse() })),
      usages: [...raw.usages].reverse(),
    } as TokenThemeTypeParityInput);

    expect(permuted).toEqual(result);
    expect(raw).toEqual(snapshot);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('#secret-light');
    expect(serialized).not.toContain('#secret-dark');
    expect(serialized).not.toContain('8px-secret');
    expect(serialized).not.toContain('4px-secret');
  });

  it('fails closed when resolution work exceeds its bound', () => {
    const tokens = Array.from({ length: 1001 }, (_, i) =>
      i === 1000 ? { key: `k${i}`, type: 'color' } : { key: `k${i}`, alias: `k${i + 1}` },
    );
    const usages = Array.from({ length: 1000 }, (_, i) => ({
      file: 'view.css',
      line: i + 1,
      key: 'k0',
    }));
    expect(() =>
      validateTokenThemeTypeParity({
        referenceTheme: 't1',
        themes: [
          { name: 't1', file: 't1.json', complete: true, tokens },
          { name: 't2', file: 't2.json', complete: true, tokens },
        ],
        usages,
      }),
    ).toThrow('resource limit');
  });

  it('rejects malformed, duplicate and oversized inputs', () => {
    const base = baseInput();
    expect(() => validateTokenThemeTypeParity({ ...base, referenceTheme: '   ' })).toThrow(
      'invalid label',
    );
    expect(() =>
      validateTokenThemeTypeParity({ ...base, themes: [...base.themes, base.themes[0]!] }),
    ).toThrow('duplicate theme');
    expect(() =>
      validateTokenThemeTypeParity({
        ...base,
        themes: [
          {
            ...base.themes[0]!,
            tokens: [
              { key: 'surface', type: 'color' },
              { key: 'surface', type: 'dimension' },
            ],
          },
        ],
      }),
    ).toThrow('duplicate token');
    expect(() =>
      validateTokenThemeTypeParity({
        ...base,
        usages: [{ file: 'src/a.css', line: 0, key: 'surface' }],
      }),
    ).toThrow('invalid line');
    expect(() =>
      validateTokenThemeTypeParity({
        ...base,
        usages: new Array(5001).fill(base.usages[0]),
      }),
    ).toThrow('invalid input');
    expect(() =>
      validateTokenThemeTypeParity({
        ...base,
        themes: [{ ...base.themes[0]!, complete: 'yes' as never }],
      }),
    ).toThrow('invalid theme');
  });
});
