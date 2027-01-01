import { describe, expect, it } from 'vitest';
import {
  THEME_TEXT_LINE_HEIGHT_FIT_LIMITS,
  THEME_TEXT_LINE_HEIGHT_FIT_VERSION,
  compareThemeTextLineHeightFit,
  type ThemeTextLineHeightFitInput,
  type ThemeTextLineHeightFitRevision,
} from '../src/theme-text-line-height-fit.js';

function makeRevision(
  overrides?: Partial<ThemeTextLineHeightFitRevision>,
): ThemeTextLineHeightFitRevision {
  return {
    themes: [
      {
        name: 'base',
        file: 'tokens/base.json',
        complete: true,
        tokens: [
          {
            key: 'font.body.size',
            value: '16',
            unit: 'px',
            location: { file: 'tokens/base.json', line: 10 },
          },
          {
            key: 'font.body.leading',
            alias: 'leading.normal',
            location: { file: 'tokens/base.json', line: 11 },
          },
          {
            key: 'leading.normal',
            value: '1.5',
            location: { file: 'tokens/base.json', line: 20 },
          },
        ],
      },
    ],
    usages: [
      {
        theme: 'base',
        styleId: 'body',
        property: 'font-size',
        key: 'font.body.size',
        location: { file: 'styles/body.css', line: 4 },
      },
      {
        theme: 'base',
        styleId: 'body',
        property: 'line-height',
        key: 'font.body.leading',
        location: { file: 'styles/body.css', line: 5 },
      },
    ],
    ...overrides,
  };
}

describe('compareThemeTextLineHeightFit', () => {
  it('reports version, Tier 0 static_tool evidence ceiling, and no visual testing claim', () => {
    const input: ThemeTextLineHeightFitInput = {
      before: makeRevision(),
      after: makeRevision(),
    };
    const result = compareThemeTextLineHeightFit(input);
    expect(result.comparatorVersion).toBe(THEME_TEXT_LINE_HEIGHT_FIT_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.visualTestingClaimed).toBe(false);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it('detects a new compression with inherited values overridden by one theme', () => {
    const makeWithCompact = (compactLeading: string): ThemeTextLineHeightFitRevision => ({
      themes: [
        {
          name: 'base',
          file: 'tokens/base.json',
          complete: true,
          tokens: [
            {
              key: 'font.body.size',
              value: '16',
              unit: 'px',
              location: { file: 'tokens/base.json', line: 10 },
            },
            {
              key: 'font.body.leading',
              alias: 'leading.normal',
              location: { file: 'tokens/base.json', line: 11 },
            },
            {
              key: 'leading.normal',
              value: '1.25',
              location: { file: 'tokens/base.json', line: 20 },
            },
          ],
        },
        {
          name: 'compact',
          file: 'tokens/compact.json',
          inherits: 'base',
          complete: true,
          tokens: [
            {
              key: 'leading.normal',
              value: compactLeading,
              location: { file: 'tokens/compact.json', line: 5 },
            },
          ],
        },
      ],
      usages: [
        {
          theme: 'base',
          styleId: 'body',
          property: 'font-size',
          key: 'font.body.size',
          location: { file: 'styles/body.css', line: 4 },
        },
        {
          theme: 'base',
          styleId: 'body',
          property: 'line-height',
          key: 'font.body.leading',
          location: { file: 'styles/body.css', line: 5 },
        },
        {
          theme: 'compact',
          styleId: 'body',
          property: 'font-size',
          key: 'font.body.size',
          location: { file: 'styles/body.css', line: 4 },
        },
        {
          theme: 'compact',
          styleId: 'body',
          property: 'line-height',
          key: 'font.body.leading',
          location: { file: 'styles/body.css', line: 5 },
        },
      ],
    });

    const result = compareThemeTextLineHeightFit({
      before: makeWithCompact('1.1'),
      after: makeWithCompact('0.9'),
    });

    expect(result.inconclusive).toEqual([]);
    expect(result.findings).toHaveLength(1);
    const finding = result.findings[0]!;
    expect(finding.code).toBe('line-height-below-font-size');
    expect(finding.status).toBe('new');
    expect(finding.evidenceLevel).toBe('static_tool');
    expect(finding.visualTestingClaimed).toBe(false);
    expect(finding.theme).toBe('compact');
    expect(finding.styleId).toBe('body');
    expect(finding.after.mode).toBe('unitless');
    expect(finding.after.fontSize.value).toBe('16');
    expect(finding.after.fontSize.unit).toBe('px');
    expect(finding.after.lineHeight.value).toBe('0.9');
    expect(finding.after.resolvedLineBox.value).toBe('14.4');
    expect(finding.after.resolvedLineBox.unit).toBe('px');
    expect(finding.after.relation).toBe('below');
    expect(finding.after.delta).toBe('-1.6');
    expect(finding.after.lineHeight.terminalTheme).toBe('compact');
    expect(finding.after.lineHeight.sourceLocation).toEqual({
      file: 'tokens/compact.json',
      line: 5,
    });
    expect(finding.after.lineHeight.aliasTargets).toEqual([
      {
        fromTheme: 'base',
        fromKey: 'font.body.leading',
        targetKey: 'leading.normal',
        location: { file: 'tokens/base.json', line: 11 },
      },
    ]);
    expect(finding.message).not.toMatch(/clip|browser|standard|wcag|pass|fail/i);
  });

  it('treats exact equality as not below font size and flags transitions from equal to below', () => {
    const rev = (lh: string, unit?: string): ThemeTextLineHeightFitRevision => ({
      themes: [
        {
          name: 'light',
          file: 'tokens/light.json',
          complete: true,
          tokens: [
            {
              key: 'size',
              value: '16',
              unit: 'px',
              location: { file: 'tokens/light.json', line: 1 },
            },
            {
              key: 'lh',
              value: lh,
              ...(unit !== undefined ? { unit } : {}),
              location: { file: 'tokens/light.json', line: 2 },
            },
          ],
        },
      ],
      usages: [
        {
          theme: 'light',
          styleId: 'caption',
          property: 'font-size',
          key: 'size',
          location: { file: 'caption.css', line: 1 },
        },
        {
          theme: 'light',
          styleId: 'caption',
          property: 'line-height',
          key: 'lh',
          location: { file: 'caption.css', line: 2 },
        },
      ],
    });

    const equalLength = compareThemeTextLineHeightFit({
      before: rev('20', 'px'),
      after: rev('16', 'px'),
    });
    expect(equalLength.findings).toEqual([]);
    expect(equalLength.inconclusive).toEqual([]);

    const equalMultiplier = compareThemeTextLineHeightFit({
      before: rev('1.2'),
      after: rev('1.000'),
    });
    expect(equalMultiplier.findings).toEqual([]);
    expect(equalMultiplier.inconclusive).toEqual([]);

    const belowFromEqual = compareThemeTextLineHeightFit({
      before: rev('1'),
      after: rev('0.99999999999999999999'),
    });
    expect(belowFromEqual.findings).toHaveLength(1);
    expect(belowFromEqual.findings[0]!.status).toBe('new');
    expect(belowFromEqual.findings[0]!.before.relation).toBe('equal');
    expect(belowFromEqual.findings[0]!.after.relation).toBe('below');
    expect(belowFromEqual.findings[0]!.after.resolvedLineBox.value).toBe('15.99999999999999999984');
  });

  it('handles fractional multipliers with exact decimal precision', () => {
    const rev = (size: string, lh: string): ThemeTextLineHeightFitRevision => ({
      themes: [
        {
          name: 'default',
          file: 'tokens.json',
          complete: true,
          tokens: [
            {
              key: 's',
              value: size,
              unit: 'rem',
              location: { file: 'tokens.json', line: 1 },
            },
            {
              key: 'h',
              value: lh,
              location: { file: 'tokens.json', line: 2 },
            },
          ],
        },
      ],
      usages: [
        {
          theme: 'default',
          styleId: 'heading',
          property: 'font-size',
          key: 's',
          location: { file: 'h.css', line: 1 },
        },
        {
          theme: 'default',
          styleId: 'heading',
          property: 'line-height',
          key: 'h',
          location: { file: 'h.css', line: 2 },
        },
      ],
    });

    const result = compareThemeTextLineHeightFit({
      before: rev('0.1', '1.00000000000000001'),
      after: rev('0.1', '0.99999999999999999'),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.before.relation).toBe('above');
    expect(result.findings[0]!.after.relation).toBe('below');
    expect(result.findings[0]!.after.resolvedLineBox.value).toBe('0.099999999999999999');
    expect(result.findings[0]!.after.delta).toBe('-0.000000000000000001');
  });

  it('detects compression caused by simultaneous font-size and line-height edits', () => {
    const rev = (size: string, lh: string): ThemeTextLineHeightFitRevision => ({
      themes: [
        {
          name: 'default',
          file: 'tokens.json',
          complete: true,
          tokens: [
            {
              key: 's',
              value: size,
              unit: 'px',
              location: { file: 'tokens.json', line: 1 },
            },
            {
              key: 'h',
              value: lh,
              unit: 'px',
              location: { file: 'tokens.json', line: 2 },
            },
          ],
        },
      ],
      usages: [
        {
          theme: 'default',
          styleId: 'title',
          property: 'font-size',
          key: 's',
          location: { file: 'title.css', line: 1 },
        },
        {
          theme: 'default',
          styleId: 'title',
          property: 'line-height',
          key: 'h',
          location: { file: 'title.css', line: 2 },
        },
      ],
    });

    const result = compareThemeTextLineHeightFit({
      before: rev('14', '16'),
      after: rev('20', '18'),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.status).toBe('new');
    expect(result.findings[0]!.before.relation).toBe('above');
    expect(result.findings[0]!.before.delta).toBe('2');
    expect(result.findings[0]!.after.mode).toBe('length');
    expect(result.findings[0]!.after.relation).toBe('below');
    expect(result.findings[0]!.after.delta).toBe('-2');
  });

  it('labels unchanged pre-existing compression as preexisting', () => {
    const rev: ThemeTextLineHeightFitRevision = {
      themes: [
        {
          name: 'default',
          file: 'tokens.json',
          complete: true,
          tokens: [
            { key: 's', value: '16', unit: 'px', location: { file: 'tokens.json', line: 1 } },
            { key: 'h', value: '14', unit: 'px', location: { file: 'tokens.json', line: 2 } },
          ],
        },
      ],
      usages: [
        {
          theme: 'default',
          styleId: 'badge',
          property: 'font-size',
          key: 's',
          location: { file: 'badge.css', line: 1 },
        },
        {
          theme: 'default',
          styleId: 'badge',
          property: 'line-height',
          key: 'h',
          location: { file: 'badge.css', line: 2 },
        },
      ],
    };

    const result = compareThemeTextLineHeightFit({ before: rev, after: rev });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.status).toBe('preexisting');
    expect(result.inconclusive).toEqual([]);
  });

  it('reports unresolved aliases, alias cycles, and incompatible units as inconclusive', () => {
    const before = makeRevision();
    const after: ThemeTextLineHeightFitRevision = {
      themes: [
        {
          name: 'default',
          file: 'tokens.json',
          complete: true,
          tokens: [
            { key: 's1', value: '16', unit: 'px', location: { file: 'tokens.json', line: 1 } },
            {
              key: 'h1',
              alias: 'missing.target',
              location: { file: 'tokens.json', line: 2 },
            },
            { key: 's2', value: '1', unit: 'rem', location: { file: 'tokens.json', line: 3 } },
            { key: 'h2', value: '18', unit: 'px', location: { file: 'tokens.json', line: 4 } },
            { key: 's3', value: '16', unit: 'px', location: { file: 'tokens.json', line: 5 } },
            { key: 'c1', alias: 'c2', location: { file: 'tokens.json', line: 6 } },
            { key: 'c2', alias: 'c1', location: { file: 'tokens.json', line: 7 } },
          ],
        },
      ],
      usages: [
        {
          theme: 'default',
          styleId: 'a-missing',
          property: 'font-size',
          key: 's1',
          location: { file: 'a.css', line: 1 },
        },
        {
          theme: 'default',
          styleId: 'a-missing',
          property: 'line-height',
          key: 'h1',
          location: { file: 'a.css', line: 2 },
        },
        {
          theme: 'default',
          styleId: 'b-units',
          property: 'font-size',
          key: 's2',
          location: { file: 'b.css', line: 1 },
        },
        {
          theme: 'default',
          styleId: 'b-units',
          property: 'line-height',
          key: 'h2',
          location: { file: 'b.css', line: 2 },
        },
        {
          theme: 'default',
          styleId: 'c-cycle',
          property: 'font-size',
          key: 's3',
          location: { file: 'c.css', line: 1 },
        },
        {
          theme: 'default',
          styleId: 'c-cycle',
          property: 'line-height',
          key: 'c1',
          location: { file: 'c.css', line: 2 },
        },
      ],
    };

    const result = compareThemeTextLineHeightFit({ before, after });
    expect(result.findings).toEqual([]);
    const byStyle = new Map(
      result.inconclusive.filter((d) => d.side === 'after').map((d) => [d.styleId, d]),
    );

    const missing = byStyle.get('a-missing')!;
    expect(missing.reason).toBe('unresolved-alias');
    expect(missing.reference).toBe('missing.target');
    expect(missing.aliasTargets).toEqual([
      {
        fromTheme: 'default',
        fromKey: 'h1',
        targetKey: 'missing.target',
        location: { file: 'tokens.json', line: 2 },
      },
    ]);

    const units = byStyle.get('b-units')!;
    expect(units.reason).toBe('incompatible-units');
    expect(units.location).toEqual({ file: 'tokens.json', line: 4 });

    const cycle = byStyle.get('c-cycle')!;
    expect(cycle.reason).toBe('alias-cycle');
    expect(cycle.reference).toBe('c1');
  });

  it('produces deterministic ordering independent of input order and never mutates input', () => {
    const rev1: ThemeTextLineHeightFitRevision = {
      themes: [
        {
          name: 'zeta',
          file: 'z.json',
          complete: true,
          tokens: [
            { key: 's', value: '16', unit: 'px', location: { file: 'z.json', line: 1 } },
            { key: 'h', value: '12', unit: 'px', location: { file: 'z.json', line: 2 } },
          ],
        },
        {
          name: 'alpha',
          file: 'a.json',
          complete: true,
          tokens: [
            { key: 's', value: '16', unit: 'px', location: { file: 'a.json', line: 1 } },
            { key: 'h', value: '10', unit: 'px', location: { file: 'a.json', line: 2 } },
          ],
        },
      ],
      usages: [
        {
          theme: 'zeta',
          styleId: 's1',
          property: 'line-height',
          key: 'h',
          location: { file: 'z.css', line: 2 },
        },
        {
          theme: 'zeta',
          styleId: 's1',
          property: 'font-size',
          key: 's',
          location: { file: 'z.css', line: 1 },
        },
        {
          theme: 'alpha',
          styleId: 's1',
          property: 'font-size',
          key: 's',
          location: { file: 'a.css', line: 1 },
        },
        {
          theme: 'alpha',
          styleId: 's1',
          property: 'line-height',
          key: 'h',
          location: { file: 'a.css', line: 2 },
        },
      ],
    };

    const rev1Reversed: ThemeTextLineHeightFitRevision = {
      themes: [...rev1.themes].reverse(),
      usages: [...rev1.usages].reverse(),
    };

    const snapshot = JSON.stringify(rev1);
    const rA = compareThemeTextLineHeightFit({ before: rev1, after: rev1 });
    const rB = compareThemeTextLineHeightFit({ before: rev1Reversed, after: rev1Reversed });
    expect(rA).toEqual(rB);
    expect(rA.findings.map((f) => f.theme)).toEqual(['alpha', 'zeta']);
    expect(JSON.stringify(rev1)).toBe(snapshot);
  });

  it('reports incomplete themes as inconclusive and rejects malformed or oversized inputs', () => {
    const incomplete: ThemeTextLineHeightFitRevision = {
      themes: [
        {
          name: 'partial',
          file: 'p.json',
          complete: false,
          tokens: [
            { key: 's', value: '16', unit: 'px', location: { file: 'p.json', line: 1 } },
            { key: 'h', value: '12', unit: 'px', location: { file: 'p.json', line: 2 } },
          ],
        },
      ],
      usages: [
        {
          theme: 'partial',
          styleId: 'body',
          property: 'font-size',
          key: 's',
          location: { file: 'p.css', line: 1 },
        },
        {
          theme: 'partial',
          styleId: 'body',
          property: 'line-height',
          key: 'h',
          location: { file: 'p.css', line: 2 },
        },
      ],
    };

    const incompleteResult = compareThemeTextLineHeightFit({
      before: incomplete,
      after: incomplete,
    });
    expect(incompleteResult.findings).toEqual([]);
    expect(incompleteResult.inconclusive).toHaveLength(1);
    expect(incompleteResult.inconclusive[0]!.reason).toBe('incomplete-theme');

    const tooManyUsages: ThemeTextLineHeightFitRevision = {
      themes: [],
      usages: Array.from(
        { length: THEME_TEXT_LINE_HEIGHT_FIT_LIMITS.maxUsagesPerRevision + 1 },
        (_, i) => ({
          theme: 't',
          styleId: `s${i}`,
          property: 'font-size' as const,
          key: 'k',
          location: { file: 'f.css', line: 1 },
        }),
      ),
    };
    expect(() =>
      compareThemeTextLineHeightFit({ before: makeRevision(), after: tooManyUsages }),
    ).toThrow('resource limit');

    const invalidDecimal: ThemeTextLineHeightFitRevision = {
      themes: [
        {
          name: 't',
          file: 't.json',
          complete: true,
          tokens: [{ key: 's', value: '1e2', unit: 'px', location: { file: 't.json', line: 1 } }],
        },
      ],
      usages: [],
    };
    expect(() =>
      compareThemeTextLineHeightFit({ before: invalidDecimal, after: invalidDecimal }),
    ).toThrow('invalid decimal');
  });
});
