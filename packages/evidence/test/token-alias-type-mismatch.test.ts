import { describe, expect, it } from 'vitest';
import {
  findTokenAliasTypeMismatches,
  type TokenAliasTypeMismatchTheme,
  type TokenAliasTypeMismatchToken,
} from '../src/token-alias-type-mismatch.js';

const theme = (
  name: string,
  tokens: TokenAliasTypeMismatchToken[],
  complete = true,
  file = `themes/${name}.json`,
): TokenAliasTypeMismatchTheme => ({
  name,
  file,
  complete,
  tokens,
});

const inventory = (...themes: TokenAliasTypeMismatchTheme[]) => ({ themes });

describe('token alias type mismatch', () => {
  it('reports newly mismatched direct and indirect aliases with stable paths and coordinates', () => {
    const result = findTokenAliasTypeMismatches({
      before: inventory(
        theme('light', [
          { key: 'brand', type: 'color' },
          { key: 'space.md', type: 'dimension' },
          { key: 'surface', alias: 'brand', type: 'color', file: 'themes/semantic.json', line: 10 },
          { key: 'button.bg', alias: 'surface', type: 'color', file: 'themes/comp.json', line: 20 },
          { key: 'badge.bg', alias: 'surface', type: 'color', file: 'themes/comp.json', line: 30 },
        ]),
      ),
      after: inventory(
        theme('light', [
          { key: 'brand', type: 'color' },
          { key: 'space.md', type: 'dimension' },
          {
            key: 'surface',
            alias: 'space.md',
            type: 'color',
            file: 'themes/semantic.json',
            line: 10,
          },
          { key: 'button.bg', alias: 'surface', type: 'color', file: 'themes/comp.json', line: 20 },
          { key: 'badge.bg', alias: 'surface', type: 'color', file: 'themes/comp.json', line: 30 },
        ]),
      ),
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      visualTestingClaimed: false,
      diagnostics: [
        {
          code: 'new-alias-type-mismatch',
          evidenceLevel: 'static_tool',
          visualTestingClaimed: false,
          theme: 'light',
          themeFile: 'themes/light.json',
          file: 'themes/comp.json',
          line: 20,
          key: 'button.bg',
          alias: 'surface',
          path: ['button.bg', 'surface', 'space.md'],
          terminalKey: 'space.md',
          expectedType: 'color',
          actualType: 'dimension',
          beforeTerminalKey: 'brand',
          beforeType: 'color',
        },
        {
          code: 'new-alias-type-mismatch',
          evidenceLevel: 'static_tool',
          visualTestingClaimed: false,
          theme: 'light',
          themeFile: 'themes/light.json',
          file: 'themes/comp.json',
          line: 30,
          key: 'badge.bg',
          alias: 'surface',
          path: ['badge.bg', 'surface', 'space.md'],
          terminalKey: 'space.md',
          expectedType: 'color',
          actualType: 'dimension',
          beforeTerminalKey: 'brand',
          beforeType: 'color',
        },
        {
          code: 'new-alias-type-mismatch',
          evidenceLevel: 'static_tool',
          visualTestingClaimed: false,
          theme: 'light',
          themeFile: 'themes/light.json',
          file: 'themes/semantic.json',
          line: 10,
          key: 'surface',
          alias: 'space.md',
          path: ['surface', 'space.md'],
          terminalKey: 'space.md',
          expectedType: 'color',
          actualType: 'dimension',
          beforeTerminalKey: 'brand',
          beforeType: 'color',
        },
      ],
    });
  });

  it('ignores compatible retargeting and pre-existing mismatches', () => {
    const result = findTokenAliasTypeMismatches({
      before: inventory(
        theme('light', [
          { key: 'blue', type: 'color' },
          { key: 'indigo', type: 'color' },
          { key: 'spacing', type: 'dimension' },
          { key: 'accent', alias: 'blue', type: 'color' },
          { key: 'legacy', alias: 'spacing', type: 'color' },
        ]),
      ),
      after: inventory(
        theme('light', [
          { key: 'blue', type: 'color' },
          { key: 'indigo', type: 'color' },
          { key: 'spacing', type: 'dimension' },
          { key: 'accent', alias: 'indigo', type: 'color' },
          { key: 'legacy', alias: 'spacing', type: 'color' },
        ]),
      ),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('scopes identical token names independently per theme', () => {
    const result = findTokenAliasTypeMismatches({
      before: inventory(
        theme('light', [
          { key: 'base', type: 'color' },
          { key: 'fg', alias: 'base', type: 'color' },
        ]),
        theme('dark', [
          { key: 'base', type: 'color' },
          { key: 'fg', alias: 'base', type: 'color' },
        ]),
      ),
      after: inventory(
        theme('light', [
          { key: 'base', type: 'color' },
          { key: 'fg', alias: 'base', type: 'color' },
        ]),
        theme('dark', [
          { key: 'base', type: 'dimension' },
          { key: 'fg', alias: 'base', type: 'color' },
        ]),
      ),
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'new-alias-type-mismatch',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        theme: 'dark',
        themeFile: 'themes/dark.json',
        file: 'themes/dark.json',
        key: 'fg',
        alias: 'base',
        path: ['fg', 'base'],
        terminalKey: 'base',
        expectedType: 'color',
        actualType: 'dimension',
        beforeTerminalKey: 'base',
        beforeType: 'color',
      },
    ]);
  });

  it('ignores unknown types, dangling references, cycles, and incomplete themes', () => {
    const result = findTokenAliasTypeMismatches({
      before: inventory(
        theme('complete', [
          { key: 'ok', type: 'color' },
          { key: 'noType' },
          { key: 'a', alias: 'ok', type: 'color' },
          { key: 'b', alias: 'ok', type: 'color' },
          { key: 'c', alias: 'ok', type: 'color' },
        ]),
        theme('partial', [{ key: 'base', type: 'color' }], false),
      ),
      after: inventory(
        theme('complete', [
          { key: 'ok', type: 'color' },
          { key: 'noType' },
          { key: 'a', alias: 'noType', type: 'color' },
          { key: 'b', alias: 'missing', type: 'color' },
          { key: 'c', alias: 'd', type: 'color' },
          { key: 'd', alias: 'c', type: 'color' },
        ]),
        theme(
          'partial',
          [
            { key: 'base', type: 'dimension' },
            { key: 'fg', alias: 'base', type: 'color' },
          ],
          false,
        ),
        theme('newOnly', [
          { key: 'base', type: 'dimension' },
          { key: 'fg', alias: 'base', type: 'color' },
        ]),
      ),
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('produces identical output under reordered themes and tokens and does not mutate input', () => {
    const before = inventory(
      theme('one', [
        { key: 'base', type: 'color' },
        { key: 'a', alias: 'base', type: 'color', line: 2 },
        { key: 'b', alias: 'base', type: 'color', line: 1 },
      ]),
      theme('two', [
        { key: 'base', type: 'color' },
        { key: 'a', alias: 'base', type: 'color', line: 1 },
      ]),
    );
    const after = inventory(
      theme('one', [
        { key: 'base', type: 'dimension' },
        { key: 'a', alias: 'base', type: 'color', line: 2 },
        { key: 'b', alias: 'base', type: 'color', line: 1 },
      ]),
      theme('two', [
        { key: 'base', type: 'dimension' },
        { key: 'a', alias: 'base', type: 'color', line: 1 },
      ]),
    );
    const snapshot = structuredClone({ before, after });

    const forward = findTokenAliasTypeMismatches({ before, after });
    const reversed = findTokenAliasTypeMismatches({
      before: inventory(
        ...[...before.themes].reverse().map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      ),
      after: inventory(
        ...[...after.themes].reverse().map((t) => ({ ...t, tokens: [...t.tokens].reverse() })),
      ),
    });

    expect(reversed).toEqual(forward);
    expect({ before, after }).toEqual(snapshot);
  });

  it('does not disclose token values even if extra properties are passed at runtime', () => {
    const result = findTokenAliasTypeMismatches({
      before: inventory(
        theme('light', [
          { key: 'base', type: 'color', value: '#secret-hex' } as TokenAliasTypeMismatchToken,
          { key: 'fg', alias: 'base', type: 'color' },
        ]),
      ),
      after: inventory(
        theme('light', [
          { key: 'base', type: 'dimension', value: '16px-secret' } as TokenAliasTypeMismatchToken,
          { key: 'fg', alias: 'base', type: 'color' },
        ]),
      ),
    });

    expect(JSON.stringify(result)).not.toContain('secret');
    expect(result.diagnostics).toHaveLength(1);
  });

  it('reuses resolved suffixes across many consumers on a shared chain', () => {
    const chainLength = 900;
    const beforeTokens: TokenAliasTypeMismatchToken[] = [
      { key: `n${chainLength}`, type: 'color' },
      ...Array.from({ length: chainLength }, (_, i) => ({
        key: `n${i}`,
        alias: `n${i + 1}`,
        type: 'color',
      })),
    ];
    const afterTokens: TokenAliasTypeMismatchToken[] = [
      { key: `n${chainLength}`, type: 'dimension' },
      ...Array.from({ length: chainLength }, (_, i) => ({
        key: `n${i}`,
        alias: `n${i + 1}`,
        type: 'color',
      })),
    ];

    const result = findTokenAliasTypeMismatches({
      before: inventory(theme('deep', beforeTokens)),
      after: inventory(theme('deep', afterTokens)),
    });

    expect(result.diagnostics).toHaveLength(chainLength);
    expect(result.diagnostics.find((d) => d.key === 'n0')?.path).toHaveLength(chainLength + 1);
  });

  it('enforces chain depth when a walk reaches a cached suffix', () => {
    const linearTokens = (aliasCount: number): TokenAliasTypeMismatchToken[] => [
      ...Array.from({ length: aliasCount }, (_, i) => ({
        key: `n${i}`,
        alias: `n${i + 1}`,
        type: 'color',
      })),
      { key: `n${aliasCount}`, type: 'color' },
    ];
    expect(
      findTokenAliasTypeMismatches({
        before: inventory(theme('depth', [])),
        after: inventory(theme('depth', linearTokens(1_024))),
      }).diagnostics,
    ).toHaveLength(0);
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(theme('depth', [])),
        after: inventory(theme('depth', linearTokens(1_025))),
      }),
    ).toThrow('resource limit');

    const tokens: TokenAliasTypeMismatchToken[] = [
      { key: 'a', alias: 'c1', type: 'color' },
      { key: 'b', alias: 'a', type: 'color' },
      ...Array.from({ length: 1_020 }, (_, i) => ({
        key: `c${i + 1}`,
        alias: i === 1_019 ? 't' : `c${i + 2}`,
        type: 'color',
      })),
      { key: 'f1', alias: 'f2', type: 'color' },
      { key: 'f2', alias: 'f3', type: 'color' },
      { key: 'f3', alias: 'b', type: 'color' },
      { key: 't', type: 'color' },
    ];

    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(theme('depth', [])),
        after: inventory(theme('depth', tokens)),
      }),
    ).toThrow('resource limit');
  });

  it('charges shared alias walks used to build diagnostic paths to the step budget', () => {
    const consumerCount = 2_000;
    const chainLength = 600;
    const tokens: TokenAliasTypeMismatchToken[] = [
      { key: `tail${chainLength}`, type: 'dimension' },
      ...Array.from({ length: chainLength }, (_, i) => ({
        key: `tail${i}`,
        alias: `tail${i + 1}`,
      })),
      ...Array.from({ length: consumerCount }, (_, i) => ({
        key: `consumer${i}`,
        alias: 'tail0',
        type: 'color',
      })),
    ];

    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(theme('shared', [])),
        after: inventory(theme('shared', tokens)),
      }),
    ).toThrow('resource limit');
  });

  it('fails closed when chain depth exceeds its bound', () => {
    const tooDeep = 1_025;
    const tokens: TokenAliasTypeMismatchToken[] = [
      { key: `n${tooDeep}`, type: 'color' },
      ...Array.from({ length: tooDeep }, (_, i) => ({
        key: `n${i}`,
        alias: `n${i + 1}`,
        type: 'color',
      })),
    ];
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(theme('deep', [{ key: 'n0', type: 'color' }])),
        after: inventory(theme('deep', tokens)),
      }),
    ).toThrow('resource limit');
  });

  it('rejects malformed, duplicate, ambiguous, and oversized inputs', () => {
    const valid = theme('light', [{ key: 'a', type: 'color' }]);
    expect(() => findTokenAliasTypeMismatches(null as never)).toThrow('invalid input');
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(valid, valid),
        after: inventory(valid),
      }),
    ).toThrow('duplicate theme');
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(
          theme('light', [
            { key: 'a', type: 'color' },
            { key: 'a', type: 'dimension' },
          ]),
        ),
        after: inventory(valid),
      }),
    ).toThrow('duplicate token');
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(theme('light', [{ key: 'a', type: 'color', line: 0 }])),
        after: inventory(valid),
      }),
    ).toThrow('invalid line');
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(theme('light', [{ key: ' ', type: 'color' }])),
        after: inventory(valid),
      }),
    ).toThrow('invalid label');
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(theme('light', [{ key: 'a', type: 'color' }], 'yes' as never)),
        after: inventory(valid),
      }),
    ).toThrow('invalid theme');
    expect(() =>
      findTokenAliasTypeMismatches({
        before: inventory(...Array.from({ length: 501 }, (_, i) => theme(`t${i}`, []))),
        after: inventory(),
      }),
    ).toThrow('invalid input');
  });
});
