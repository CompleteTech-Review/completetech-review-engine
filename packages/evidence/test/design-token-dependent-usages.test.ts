import { describe, expect, it } from 'vitest';
import {
  findDesignTokenDependentUsages,
  type DesignTokenDependentUsagesInput,
} from '../src/design-token-dependent-usages.js';

const makeInput = (): DesignTokenDependentUsagesInput => ({
  themes: [
    {
      name: 'light',
      file: 'themes/light.json',
      complete: true,
      tokens: [
        { key: 'buttonText', alias: 'controlText' },
        { key: 'label', alias: 'controlText' },
        { key: 'controlText', alias: 'ink' },
        { key: 'ink' },
        { key: 'unused' },
      ],
    },
    {
      name: 'dark',
      file: 'themes/dark.json',
      complete: true,
      tokens: [{ key: 'buttonText', alias: 'other' }, { key: 'other' }],
    },
  ],
  usages: [
    { theme: 'light', file: 'src/button.css', line: 2, key: 'buttonText' },
    { theme: 'light', file: 'src/label.css', line: 4, key: 'label' },
    { theme: 'dark', file: 'src/button.css', line: 2, key: 'buttonText' },
  ],
  changedTokens: [{ theme: 'light', key: 'ink' }],
});

describe('design token dependent usages', () => {
  it('traces direct usage and a shared alias tail with explanation paths', () => {
    const result = findDesignTokenDependentUsages(makeInput());
    expect(result.diagnostics).toEqual([
      {
        code: 'potential-impact',
        theme: 'light',
        themeFile: 'themes/light.json',
        changedKey: 'ink',
        file: 'src/button.css',
        line: 2,
        key: 'buttonText',
        path: ['buttonText', 'controlText', 'ink'],
      },
      {
        code: 'potential-impact',
        theme: 'light',
        themeFile: 'themes/light.json',
        changedKey: 'ink',
        file: 'src/label.css',
        line: 4,
        key: 'label',
        path: ['label', 'controlText', 'ink'],
      },
    ]);
  });

  it('handles multiple changed ancestors and scopes identical keys by theme', () => {
    const input = {
      ...makeInput(),
      changedTokens: [
        { theme: 'light', key: 'controlText' },
        { theme: 'light', key: 'ink' },
        { theme: 'dark', key: 'other' },
      ],
    };
    const diagnostics = findDesignTokenDependentUsages(input).diagnostics;
    expect(diagnostics.filter((item) => item.code === 'potential-impact')).toHaveLength(5);
    expect(diagnostics.filter((item) => item.theme === 'dark')).toEqual([
      {
        code: 'potential-impact',
        theme: 'dark',
        themeFile: 'themes/dark.json',
        changedKey: 'other',
        file: 'src/button.css',
        line: 2,
        key: 'buttonText',
        path: ['buttonText', 'other'],
      },
    ]);
  });

  it('keeps incomplete themes, missing references and cycles distinct', () => {
    const result = findDesignTokenDependentUsages({
      themes: [
        { name: 'partial', file: 'partial.json', complete: false, tokens: [{ key: 'a' }] },
        {
          name: 'full',
          file: 'full.json',
          complete: true,
          tokens: [
            { key: 'loop', alias: 'again' },
            { key: 'again', alias: 'loop' },
          ],
        },
      ],
      usages: [
        { theme: 'partial', file: 'view.css', line: 1, key: 'a' },
        { theme: 'full', file: 'view.css', line: 2, key: 'loop' },
      ],
      changedTokens: [
        { theme: 'partial', key: 'a' },
        { theme: 'full', key: 'absent' },
        { theme: 'full', key: 'loop' },
      ],
    });
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'missing-reference',
      'alias-cycle',
      'incomplete-theme',
    ]);
  });

  it('rejects traversal that exceeds the bounded work budget', () => {
    const tokens = Array.from({ length: 1500 }, (_, index) =>
      index === 1499 ? { key: `k${index}` } : { key: `k${index}`, alias: `k${index + 1}` },
    );
    expect(() =>
      findDesignTokenDependentUsages({
        themes: [{ name: 't', file: 'theme.json', complete: true, tokens }],
        usages: [{ theme: 't', file: 'view.css', line: 1, key: 'k0' }],
        changedTokens: tokens.map((token) => ({ theme: 't', key: token.key })),
      }),
    ).toThrow('resource limit');
  });
});
