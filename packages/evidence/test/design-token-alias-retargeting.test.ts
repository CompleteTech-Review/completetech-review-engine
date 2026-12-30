import { describe, expect, it } from 'vitest';
import {
  compareDesignTokenAliasRetargeting,
  type DesignTokenAliasRetargetingInput,
} from '../src/design-token-alias-retargeting.js';

const theme = (
  name: string,
  tokens: readonly { key: string; alias?: string }[],
  complete = true,
) => ({ name, file: `${name}.json`, complete, tokens });

const usage = (themeName: string, key: string, line: number) => ({
  theme: themeName,
  file: 'src/view.css',
  line,
  key,
});

describe('design token alias retargeting', () => {
  it('reports only a changed terminal and preserves both terminal identities per theme', () => {
    const input: DesignTokenAliasRetargetingInput = {
      before: {
        themes: [
          theme('light', [
            { key: 'surface', alias: 'surface-old' },
            { key: 'surface-old' },
            { key: 'border', alias: 'border-old' },
            { key: 'border-old', alias: 'gray' },
            { key: 'gray' },
          ]),
          theme('dark', [{ key: 'surface', alias: 'night' }, { key: 'night' }]),
        ],
      },
      after: {
        themes: [
          theme('light', [
            { key: 'surface', alias: 'surface-new' },
            { key: 'surface-new' },
            { key: 'border', alias: 'border-new' },
            { key: 'border-new', alias: 'gray' },
            { key: 'gray' },
          ]),
          theme('dark', [{ key: 'surface', alias: 'day' }, { key: 'day' }]),
        ],
      },
      usages: [
        usage('light', 'surface', 1),
        usage('light', 'border', 2),
        usage('dark', 'surface', 1),
      ],
    };

    expect(compareDesignTokenAliasRetargeting(input).diagnostics).toEqual([
      {
        code: 'terminal-retargeted',
        theme: 'dark',
        themeFile: 'dark.json',
        file: 'src/view.css',
        line: 1,
        key: 'surface',
        beforeTerminalKey: 'night',
        afterTerminalKey: 'day',
      },
      {
        code: 'terminal-retargeted',
        theme: 'light',
        themeFile: 'light.json',
        file: 'src/view.css',
        line: 1,
        key: 'surface',
        beforeTerminalKey: 'surface-old',
        afterTerminalKey: 'surface-new',
      },
    ]);
  });

  it('separates absent themes, incomplete inventories, missing references and cycles', () => {
    const result = compareDesignTokenAliasRetargeting({
      before: {
        themes: [
          theme('known', [
            { key: 'missing', alias: 'absent' },
            { key: 'loop', alias: 'loop2' },
            { key: 'loop2', alias: 'loop' },
            { key: 'partial', alias: 'defined' },
          ]),
          theme('partial-theme', [{ key: 'partial' }], false),
        ],
      },
      after: {
        themes: [theme('known', [{ key: 'missing' }, { key: 'loop' }, { key: 'partial' }])],
      },
      usages: [
        usage('known', 'missing', 1),
        usage('known', 'loop', 2),
        usage('known', 'partial', 3),
        usage('partial-theme', 'partial', 4),
        usage('absent-theme', 'x', 5),
      ],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'unresolved-chain',
        reason: 'unknown-theme',
        side: 'before',
        theme: 'absent-theme',
        file: 'src/view.css',
        line: 5,
        key: 'x',
      },
      {
        code: 'unresolved-chain',
        reason: 'missing-reference',
        side: 'before',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 1,
        key: 'missing',
        reference: 'absent',
      },
      {
        code: 'unresolved-chain',
        reason: 'alias-cycle',
        side: 'before',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 2,
        key: 'loop',
        reference: 'loop',
      },
      {
        code: 'unresolved-chain',
        reason: 'missing-reference',
        side: 'before',
        theme: 'known',
        themeFile: 'known.json',
        file: 'src/view.css',
        line: 3,
        key: 'partial',
        reference: 'defined',
      },
      {
        code: 'unresolved-chain',
        reason: 'incomplete-theme',
        side: 'before',
        theme: 'partial-theme',
        themeFile: 'partial-theme.json',
        file: 'src/view.css',
        line: 4,
        key: 'partial',
      },
    ]);
  });

  it('resolves a deep chain near the bounded token limit', () => {
    const tokens = Array.from({ length: 19_999 }, (_, index) =>
      index === 19_998 ? { key: `k${index}` } : { key: `k${index}`, alias: `k${index + 1}` },
    );
    const result = compareDesignTokenAliasRetargeting({
      before: { themes: [theme('main', tokens)] },
      after: {
        themes: [
          theme('main', [
            ...tokens.slice(0, 10_000),
            { key: 'k10000', alias: 'k15000' },
            ...tokens.slice(15_000),
          ]),
        ],
      },
      usages: [usage('main', 'k0', 1)],
    });
    expect(result.diagnostics).toEqual([]);
  });
});
