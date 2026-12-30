import { describe, expect, it } from 'vitest';
import {
  compareThemeTokenReferences,
  type ThemeTokenSnapshot,
} from '../src/theme-token-regressions.js';

const snapshot = (
  themeTokens: readonly { key: string; alias?: string }[],
  usages: ThemeTokenSnapshot['usages'] = [
    { usageId: 'button.color', theme: 'light', file: 'src/ui.css', line: 4, key: 'button' },
  ],
  complete = true,
): ThemeTokenSnapshot => ({
  themes: [{ name: 'light', file: 'tokens/light.json', complete, tokens: themeTokens }],
  usages,
});

describe('theme token regressions', () => {
  it('reports an alias removed in one theme only, with head location and diagnostic', () => {
    const before: ThemeTokenSnapshot = {
      themes: [
        {
          name: 'light',
          file: 'light.json',
          complete: true,
          tokens: [{ key: 'button', alias: 'ink' }, { key: 'ink' }],
        },
        {
          name: 'dark',
          file: 'dark.json',
          complete: true,
          tokens: [{ key: 'button', alias: 'ink' }, { key: 'ink' }],
        },
      ],
      usages: [
        { usageId: 'light-button', theme: 'light', file: 'ui.css', line: 4, key: 'button' },
        { usageId: 'dark-button', theme: 'dark', file: 'ui.css', line: 5, key: 'button' },
      ],
    };
    const head: ThemeTokenSnapshot = {
      ...before,
      themes: [
        {
          name: 'light',
          file: 'light.json',
          complete: true,
          tokens: [{ key: 'button', alias: 'ink' }],
        },
        before.themes[1]!,
      ],
      usages: before.usages.map((usage) => ({ ...usage, line: usage.line + 10 })),
    };
    const result = compareThemeTokenReferences(before, head);
    expect(result.regressions).toEqual([
      {
        usageId: 'light-button',
        status: 'new',
        head: expect.objectContaining({ code: 'missing-reference', line: 14, reference: 'ink' }),
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('keeps unchanged broken usage preexisting when its line moves', () => {
    const before = snapshot([{ key: 'button', alias: 'gone' }]);
    const head = snapshot(
      [{ key: 'button', alias: 'gone' }],
      before.usages.map((usage) => ({ ...usage, line: 99 })),
    );
    const result = compareThemeTokenReferences(before, head);
    expect(result.regressions).toEqual([
      {
        usageId: 'button.color',
        status: 'preexisting',
        before: expect.objectContaining({ line: 4 }),
        head: expect.objectContaining({ line: 99 }),
      },
    ]);
  });

  it('reports a newly introduced alias cycle', () => {
    const result = compareThemeTokenReferences(
      snapshot([{ key: 'button' }]),
      snapshot([
        { key: 'button', alias: 'loop' },
        { key: 'loop', alias: 'button' },
      ]),
    );
    expect(result.regressions[0]).toMatchObject({
      status: 'new',
      head: { code: 'alias-cycle', reference: 'button' },
    });
  });

  it('does not call an incomplete or unknown head result resolved', () => {
    const prior = snapshot([{ key: 'button', alias: 'absent' }]);
    const partial = compareThemeTokenReferences(
      prior,
      snapshot([{ key: 'button', alias: 'absent' }], prior.usages, false),
    );
    expect(partial.regressions[0]).toMatchObject({
      status: 'unresolved',
      head: { code: 'unknown-reference' },
    });
    expect(partial.incompleteInventory).toEqual([
      { side: 'head', theme: 'light', file: 'tokens/light.json' },
    ]);
    const unknown = compareThemeTokenReferences(prior, {
      themes: [],
      usages: prior.usages.map((usage) => ({ ...usage, theme: 'missing' })),
    });
    expect(unknown.regressions[0]).toMatchObject({
      status: 'unresolved',
      head: { code: 'unknown-theme' },
    });
    expect(unknown.unknownThemes).toEqual([{ side: 'head', usageId: 'button.color' }]);
  });

  it('rejects duplicate usage identities and orders output independently of inventory order', () => {
    const base = snapshot([{ key: 'button', alias: 'gone' }]);
    expect(() =>
      compareThemeTokenReferences(base, { ...base, usages: [...base.usages, base.usages[0]!] }),
    ).toThrow('duplicate usage identity');
    const usages = [
      { usageId: 'z', theme: 'light', file: 'z.css', line: 2, key: 'absent' },
      { usageId: 'a', theme: 'light', file: 'a.css', line: 1, key: 'absent' },
    ];
    const forward = compareThemeTokenReferences(snapshot([], usages), snapshot([], usages));
    const reverse = compareThemeTokenReferences(
      snapshot([], [...usages].reverse()),
      snapshot([], [...usages].reverse()),
    );
    expect(reverse).toEqual(forward);
    expect(forward.regressions.map((item) => item.usageId)).toEqual(['a', 'z']);
  });
});
