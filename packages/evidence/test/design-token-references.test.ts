import { describe, expect, it } from 'vitest';
import { validateDesignTokenReferences } from '../src/design-token-references.js';

const input = () => ({
  themes: [
    {
      name: 'light',
      file: 'themes/light.json',
      complete: true,
      tokens: [
        { key: 'text', alias: 'ink' },
        { key: 'ink', alias: 'black' },
        { key: 'black' },
        { key: 'loop', alias: 'other' },
        { key: 'other', alias: 'loop' },
        { key: 'broken', alias: 'absent' },
      ],
    },
    {
      name: 'dark',
      file: 'themes/dark.json',
      complete: false,
      tokens: [{ key: 'text', alias: 'absent' }],
    },
  ],
  usages: [
    { theme: 'light', file: 'src/a.css', line: 1, key: 'text' },
    { theme: 'dark', file: 'src/a.css', line: 2, key: 'text' },
    { theme: 'light', file: 'src/a.css', line: 3, key: 'broken' },
    { theme: 'light', file: 'src/a.css', line: 4, key: 'loop' },
    { theme: 'none', file: 'src/a.css', line: 5, key: 'text' },
    { theme: 'light', file: 'src/b.css', line: 6, key: 'missing' },
  ],
});

describe('design token references', () => {
  it('resolves aliases per theme and distinguishes gaps, cycles and unknown inventories', () => {
    expect(validateDesignTokenReferences(input()).diagnostics).toEqual([
      {
        code: 'unknown-reference',
        theme: 'dark',
        themeFile: 'themes/dark.json',
        file: 'src/a.css',
        line: 2,
        key: 'text',
        reference: 'absent',
      },
      {
        code: 'missing-reference',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 3,
        key: 'broken',
        reference: 'absent',
      },
      {
        code: 'alias-cycle',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/a.css',
        line: 4,
        key: 'loop',
        reference: 'loop',
      },
      {
        code: 'missing-reference',
        theme: 'light',
        themeFile: 'themes/light.json',
        file: 'src/b.css',
        line: 6,
        key: 'missing',
        reference: 'missing',
      },
      { code: 'unknown-theme', theme: 'none', file: 'src/a.css', line: 5, key: 'text' },
    ]);
  });

  it('deduplicates exact usages, retains distinct locations and produces stable output', () => {
    const original = input();
    const usage = original.usages[2]!;
    const modified = { ...original, usages: [...original.usages, usage, { ...usage, line: 7 }] };
    const result = validateDesignTokenReferences(modified);
    expect(result.diagnostics.filter((d) => d.key === 'broken')).toHaveLength(2);
    expect(
      validateDesignTokenReferences({
        themes: [...modified.themes].reverse(),
        usages: [...modified.usages].reverse(),
      }),
    ).toEqual(result);
    expect(original).toEqual(input());
  });

  it('reports direct omissions as unknown in incomplete themes and cycles regardless of completeness', () => {
    const themes = [
      {
        name: 'partial',
        file: 'theme.json',
        complete: false,
        tokens: [{ key: 'a', alias: 'b' }, { key: 'b', alias: 'a' }, { key: 'defined' }],
      },
    ];
    const usages = ['missing', 'a', 'defined'].map((key, index) => ({
      theme: 'partial',
      file: 'view.css',
      line: index + 1,
      key,
    }));
    expect(validateDesignTokenReferences({ themes, usages }).diagnostics).toEqual([
      {
        code: 'unknown-reference',
        theme: 'partial',
        themeFile: 'theme.json',
        file: 'view.css',
        line: 1,
        key: 'missing',
        reference: 'missing',
      },
      {
        code: 'alias-cycle',
        theme: 'partial',
        themeFile: 'theme.json',
        file: 'view.css',
        line: 2,
        key: 'a',
        reference: 'a',
      },
    ]);
  });

  it('fails closed when resolution work exceeds its bound', () => {
    const tokens = Array.from({ length: 1001 }, (_, i) =>
      i === 1000 ? { key: `k${i}` } : { key: `k${i}`, alias: `k${i + 1}` },
    );
    const usages = Array.from({ length: 1000 }, (_, i) => ({
      theme: 't',
      file: 'view.css',
      line: i + 1,
      key: 'k0',
    }));
    expect(() =>
      validateDesignTokenReferences({
        themes: [{ name: 't', file: 'theme.json', complete: true, tokens }],
        usages,
      }),
    ).toThrow('resource limit');
  });

  it('rejects malformed, ambiguous and oversized inputs', () => {
    const base = input();
    expect(() =>
      validateDesignTokenReferences({ ...base, themes: [...base.themes, base.themes[0]!] }),
    ).toThrow();
    expect(() =>
      validateDesignTokenReferences({
        ...base,
        themes: [{ ...base.themes[0]!, tokens: [{ key: 'a' }, { key: 'a' }] }],
      }),
    ).toThrow();
    expect(() =>
      validateDesignTokenReferences({
        ...base,
        usages: [{ theme: 'light', file: 'a', line: 0, key: 'a' }],
      }),
    ).toThrow();
    expect(() =>
      validateDesignTokenReferences({ ...base, usages: new Array(5001).fill(base.usages[0]) }),
    ).toThrow();
    expect(() =>
      validateDesignTokenReferences({
        ...base,
        themes: [{ ...base.themes[0]!, complete: 'yes' as never }],
      }),
    ).toThrow();
  });
});
