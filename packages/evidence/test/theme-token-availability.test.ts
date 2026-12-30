import { describe, expect, it } from 'vitest';
import {
  compareThemeTokenAvailability,
  type ThemeTokenAvailabilityInput,
} from '../src/theme-token-availability.js';

const input = (): ThemeTokenAvailabilityInput => ({
  before: {
    themes: [
      {
        name: 'light',
        file: 'before/light.json',
        complete: true,
        tokens: [{ key: 'surface', value: '#fff' }, { key: 'text', alias: 'ink' }, { key: 'ink' }],
      },
      { name: 'dark', file: 'before/dark.json', complete: true, tokens: [{ key: 'surface' }] },
      { name: 'retired', file: 'before/retired.json', complete: true, tokens: [{ key: 'old' }] },
    ],
  },
  after: {
    themes: [
      { name: 'light', file: 'after/light.json', complete: true, tokens: [{ key: 'surface' }] },
      {
        name: 'dark',
        file: 'after/dark.json',
        complete: true,
        tokens: [{ key: 'surface' }, { key: 'text', alias: 'ink' }, { key: 'ink' }],
      },
    ],
  },
});

describe('theme token availability', () => {
  it('reports confirmed loss per theme and preserves both source file identities', () => {
    expect(compareThemeTokenAvailability(input()).diagnostics).toEqual([
      {
        code: 'token-lost',
        theme: 'light',
        beforeThemeFile: 'before/light.json',
        afterThemeFile: 'after/light.json',
        key: 'ink',
      },
      {
        code: 'token-lost',
        theme: 'light',
        beforeThemeFile: 'before/light.json',
        afterThemeFile: 'after/light.json',
        key: 'text',
      },
    ]);
  });

  it('treats retained aliases as available under their original keys and ignores value changes', () => {
    const original = input();
    const after = {
      themes: original.before.themes.map((theme) => ({
        ...theme,
        file: `after/${theme.name}.json`,
        tokens: theme.tokens.map((token) => ({ ...token, value: 'changed' })),
      })),
    };
    expect(compareThemeTokenAvailability({ before: original.before, after }).diagnostics).toEqual(
      [],
    );
  });

  it('does not treat an alias target change as loss of the retained alias key', () => {
    const result = compareThemeTokenAvailability({
      before: {
        themes: [
          {
            name: 'dark',
            file: 'before/dark.json',
            complete: true,
            tokens: [{ key: 'text', alias: 'ink' }, { key: 'ink' }, { key: 'paper' }],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'dark',
            file: 'after/dark.json',
            complete: true,
            tokens: [{ key: 'text', alias: 'paper' }, { key: 'ink' }, { key: 'paper' }],
          },
        ],
      },
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes incomplete inventory from confirmed loss and ignores removed themes', () => {
    const original = input();
    const result = compareThemeTokenAvailability({
      before: original.before,
      after: {
        themes: [
          {
            name: 'light',
            file: 'after/light.json',
            complete: false,
            tokens: [{ key: 'surface' }],
          },
        ],
      },
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-availability',
        theme: 'light',
        beforeThemeFile: 'before/light.json',
        afterThemeFile: 'after/light.json',
        key: 'ink',
      },
      {
        code: 'unknown-availability',
        theme: 'light',
        beforeThemeFile: 'before/light.json',
        afterThemeFile: 'after/light.json',
        key: 'text',
      },
    ]);
  });

  it('is independent of inventory and declaration order', () => {
    const original = input();
    const reversed = {
      before: {
        themes: [...original.before.themes].reverse().map((theme) => ({
          ...theme,
          tokens: [...theme.tokens].reverse(),
        })),
      },
      after: {
        themes: [...original.after.themes].reverse().map((theme) => ({
          ...theme,
          tokens: [...theme.tokens].reverse(),
        })),
      },
    };
    expect(compareThemeTokenAvailability(reversed)).toEqual(
      compareThemeTokenAvailability(original),
    );
  });

  it('rejects duplicate themes and token declarations', () => {
    const original = input();
    expect(() =>
      compareThemeTokenAvailability({
        ...original,
        before: { themes: [...original.before.themes, original.before.themes[0]!] },
      }),
    ).toThrow();
    expect(() =>
      compareThemeTokenAvailability({
        ...original,
        after: {
          themes: [
            {
              name: 'light',
              file: 'after/light.json',
              complete: true,
              tokens: [{ key: 'same' }, { key: 'same', alias: 'other' }],
            },
          ],
        },
      }),
    ).toThrow();
  });
});
