import { describe, expect, it } from 'vitest';
import {
  compareTypographyTokenFit,
  TYPOGRAPHY_TOKEN_FIT_VERSION,
  type TypographyTokenFitInput,
} from '../src/typography-token-fit.js';

const sample = (): TypographyTokenFitInput => ({
  before: {
    themes: [{ name: 'light', file: 'theme.json', complete: true }],
    observations: [
      {
        id: 'body',
        theme: 'light',
        style: 'body',
        minimumRatio: 1.5,
        fontSize: { value: 16, unit: 'px', source: { file: 'theme.json', line: 2 } },
        lineHeight: { value: 24, unit: 'px', source: { file: 'theme.json', line: 3 } },
      },
    ],
  },
  after: {
    themes: [{ name: 'light', file: 'theme-v2.json', complete: true }],
    observations: [
      {
        id: 'body',
        theme: 'light',
        style: 'body',
        minimumRatio: 1.5,
        fontSize: { value: 18, unit: 'px', source: { file: 'theme-v2.json', line: 2 } },
        lineHeight: { value: 24, unit: 'px', source: { file: 'theme-v2.json', line: 3 } },
      },
    ],
  },
});

type Mutable<T> = {
  -readonly [Key in keyof T]: T[Key] extends readonly (infer Item)[]
    ? Mutable<Item>[]
    : T[Key] extends object
      ? Mutable<T[Key]>
      : T[Key];
};

describe('typography token fit', () => {
  it('reports a font size increase that makes a previously meeting ratio fall below its declared minimum', () => {
    const result = compareTypographyTokenFit(sample());
    expect(result.comparatorVersion).toBe(TYPOGRAPHY_TOKEN_FIT_VERSION);
    expect(result.regressions).toHaveLength(1);
    expect(result.regressions[0]).toMatchObject({
      code: 'minimum-line-height-regressed',
      id: 'body',
      beforeRatio: 1.5,
      afterRatio: 4 / 3,
    });
  });

  it('accepts proportional scaling and exact equality at the threshold', () => {
    const input = structuredClone(sample()) as Mutable<TypographyTokenFitInput>;
    input.after.observations[0]!.fontSize = {
      value: 20,
      unit: 'px',
      source: { file: 'new.json', line: 1 },
    };
    input.after.observations[0]!.lineHeight = {
      value: 30,
      unit: 'px',
      source: { file: 'new.json', line: 2 },
    };
    expect(compareTypographyTokenFit(input).regressions).toEqual([]);
    input.after.observations[0]!.lineHeight = {
      value: 29.999,
      unit: 'px',
      source: { file: 'new.json', line: 2 },
    };
    expect(compareTypographyTokenFit(input).regressions).toHaveLength(1);
  });

  it('uses unitless multipliers and keeps independent theme overrides independent', () => {
    const input = structuredClone(sample()) as Mutable<TypographyTokenFitInput>;
    input.before.themes.push({ name: 'dark', file: 'dark.json', complete: true });
    input.after.themes.push({ name: 'dark', file: 'dark-v2.json', complete: true });
    input.before.observations.push({
      ...input.before.observations[0]!,
      id: 'dark-body',
      theme: 'dark',
    });
    input.after.observations.push({
      ...input.after.observations[0]!,
      id: 'dark-body',
      theme: 'dark',
      lineHeight: { value: 1.6, unit: 'unitless', source: { file: 'dark-v2.json', line: 3 } },
    });
    const result = compareTypographyTokenFit(input);
    expect(result.regressions.map((item) => item.id)).toEqual(['body']);
  });

  it('separates aliases, mixed units, incomplete inventories, and rejects duplicate identities', () => {
    const input = structuredClone(sample()) as Mutable<TypographyTokenFitInput>;
    input.before.observations.push({
      ...input.before.observations[0]!,
      id: 'alias',
      lineHeight: { alias: 'line.body', source: { file: 'theme.json', line: 8 } },
    });
    input.after.observations.push({
      ...input.after.observations[0]!,
      id: 'alias',
      lineHeight: { alias: 'line.body', source: { file: 'theme-v2.json', line: 8 } },
    });
    input.before.observations.push({
      ...input.before.observations[0]!,
      id: 'mixed',
      lineHeight: { value: 1.5, unit: 'em', source: { file: 'theme.json', line: 9 } },
    });
    input.after.observations.push({
      ...input.after.observations[0]!,
      id: 'mixed',
      lineHeight: { value: 1.4, unit: 'em', source: { file: 'theme-v2.json', line: 9 } },
    });
    input.after.themes[0]!.complete = false;
    const result = compareTypographyTokenFit(input);
    expect(result.unresolved.map((item) => item.code)).toContain('unresolved-alias');
    expect(result.unresolved.map((item) => item.code)).toContain('mixed-units');
    expect(result.incompleteThemes).toEqual([
      { side: 'after', theme: 'light', file: 'theme-v2.json' },
    ]);
    expect(() =>
      compareTypographyTokenFit({
        ...input,
        after: {
          ...input.after,
          observations: [...input.after.observations, input.after.observations[0]!],
        },
      }),
    ).toThrow('duplicate observation identity');
  });
});
