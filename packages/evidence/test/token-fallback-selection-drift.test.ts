import { describe, expect, it } from 'vitest';
import { DESIGN_TOKEN_FALLBACKS_VERSION } from '../src/design-token-fallbacks.js';
import {
  TOKEN_FALLBACK_SELECTION_DRIFT_VERSION,
  compareTokenFallbackSelectionDrift,
  type TokenFallbackDriftRevision,
  type TokenFallbackSelectionDriftInput,
} from '../src/token-fallback-selection-drift.js';

const lightTheme = (tokens: TokenFallbackDriftRevision['themes'][number]['tokens']) => ({
  name: 'light',
  file: 'themes/light.json',
  complete: true,
  tokens,
});

const darkTheme = (tokens: TokenFallbackDriftRevision['themes'][number]['tokens']) => ({
  name: 'dark',
  file: 'themes/dark.json',
  complete: true,
  tokens,
});

describe('token fallback selection drift', () => {
  it('surfaces reference-to-reference substitution when a usage moves lines', () => {
    const input: TokenFallbackSelectionDriftInput = {
      base: {
        themes: [lightTheme([{ key: 'altA' }, { key: 'altB' }])],
        usages: [
          {
            id: 'button.text',
            theme: 'light',
            file: 'src/button.css',
            line: 10,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/button.css', line: 10 }],
          },
        ],
      },
      head: {
        themes: [lightTheme([{ key: 'altA' }, { key: 'altB' }])],
        usages: [
          {
            id: 'button.text',
            theme: 'light',
            file: 'src/button.css',
            line: 42,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altB', file: 'src/button.css', line: 42 }],
          },
        ],
      },
    };

    const report = compareTokenFallbackSelectionDrift(input);
    expect(report).toEqual({
      comparatorVersion: TOKEN_FALLBACK_SELECTION_DRIFT_VERSION,
      evaluatorVersion: DESIGN_TOKEN_FALLBACKS_VERSION,
      evidenceLevel: 'static_tool',
      findings: [
        {
          classification: 'fallback-substituted',
          theme: 'light',
          id: 'button.text',
          base: {
            status: 'fallback',
            themeFile: 'themes/light.json',
            file: 'src/button.css',
            line: 10,
            key: 'missing',
            fallbackIndex: 0,
            sourceFile: 'src/button.css',
            sourceLine: 10,
            reference: 'altA',
          },
          head: {
            status: 'fallback',
            themeFile: 'themes/light.json',
            file: 'src/button.css',
            line: 42,
            key: 'missing',
            fallbackIndex: 0,
            sourceFile: 'src/button.css',
            sourceLine: 42,
            reference: 'altB',
          },
        },
      ],
    });
  });

  it('surfaces reference-to-literal and literal-to-reference switches without exposing literal values', () => {
    const input: TokenFallbackSelectionDriftInput = {
      base: {
        themes: [lightTheme([{ key: 'safeRef' }])],
        usages: [
          {
            id: 'ref-to-lit',
            theme: 'light',
            file: 'src/a.css',
            line: 2,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'safeRef', file: 'src/a.css', line: 2 }],
          },
          {
            id: 'lit-to-ref',
            theme: 'light',
            file: 'src/a.css',
            line: 3,
            key: 'missing',
            fallbacks: [{ kind: 'literal', value: '#secret-base', file: 'src/a.css', line: 3 }],
          },
          {
            id: 'lit-to-lit',
            theme: 'light',
            file: 'src/a.css',
            line: 4,
            key: 'missing',
            fallbacks: [{ kind: 'literal', value: '#secret-old', file: 'src/a.css', line: 4 }],
          },
        ],
      },
      head: {
        themes: [lightTheme([{ key: 'safeRef' }])],
        usages: [
          {
            id: 'ref-to-lit',
            theme: 'light',
            file: 'src/a.css',
            line: 2,
            key: 'missing',
            fallbacks: [{ kind: 'literal', value: '#secret-head', file: 'src/a.css', line: 2 }],
          },
          {
            id: 'lit-to-ref',
            theme: 'light',
            file: 'src/a.css',
            line: 3,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'safeRef', file: 'src/a.css', line: 3 }],
          },
          {
            id: 'lit-to-lit',
            theme: 'light',
            file: 'src/a.css',
            line: 4,
            key: 'missing',
            fallbacks: [{ kind: 'literal', value: '#secret-new', file: 'src/a.css', line: 4 }],
          },
        ],
      },
    };

    const report = compareTokenFallbackSelectionDrift(input);
    expect(report.findings.map((finding) => [finding.id, finding.classification])).toEqual([
      ['lit-to-ref', 'fallback-substituted'],
      ['ref-to-lit', 'fallback-substituted'],
    ]);
    expect(JSON.stringify(report)).not.toContain('#secret');
  });

  it('ignores reordered unreachable candidates when the same reference wins at a new index', () => {
    const input: TokenFallbackSelectionDriftInput = {
      base: {
        themes: [
          lightTheme([
            { key: 'winner' },
            { key: 'loopA', alias: 'loopB' },
            { key: 'loopB', alias: 'loopA' },
          ]),
        ],
        usages: [
          {
            id: 'panel.bg',
            theme: 'light',
            file: 'src/panel.css',
            line: 5,
            key: 'missing',
            fallbacks: [
              { kind: 'reference', key: 'dead1', file: 'src/panel.css', line: 5 },
              { kind: 'reference', key: 'winner', file: 'src/panel.css', line: 5 },
              { kind: 'reference', key: 'dead2', file: 'src/panel.css', line: 5 },
            ],
          },
        ],
      },
      head: {
        themes: [
          lightTheme([
            { key: 'winner' },
            { key: 'loopA', alias: 'loopB' },
            { key: 'loopB', alias: 'loopA' },
          ]),
        ],
        usages: [
          {
            id: 'panel.bg',
            theme: 'light',
            file: 'src/panel.css',
            line: 18,
            key: 'missing',
            fallbacks: [
              { kind: 'reference', key: 'loopA', file: 'src/panel.css', line: 18 },
              { kind: 'reference', key: 'dead2', file: 'src/panel.css', line: 18 },
              { kind: 'reference', key: 'winner', file: 'src/panel.css', line: 18 },
              { kind: 'reference', key: 'dead1', file: 'src/panel.css', line: 18 },
            ],
          },
        ],
      },
    };

    const report = compareTokenFallbackSelectionDrift(input);
    expect(report.findings).toEqual([]);
  });

  it('isolates themes even when caller usage identities match', () => {
    const input: TokenFallbackSelectionDriftInput = {
      base: {
        themes: [
          lightTheme([{ key: 'altA' }, { key: 'altB' }]),
          darkTheme([{ key: 'altA' }, { key: 'altB' }]),
        ],
        usages: [
          {
            id: 'shared.id',
            theme: 'light',
            file: 'src/card.css',
            line: 1,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/card.css', line: 1 }],
          },
          {
            id: 'shared.id',
            theme: 'dark',
            file: 'src/card.css',
            line: 1,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/card.css', line: 1 }],
          },
        ],
      },
      head: {
        themes: [
          lightTheme([{ key: 'altA' }, { key: 'altB' }]),
          darkTheme([{ key: 'altA' }, { key: 'altB' }]),
        ],
        usages: [
          {
            id: 'shared.id',
            theme: 'light',
            file: 'src/card.css',
            line: 1,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/card.css', line: 1 }],
          },
          {
            id: 'shared.id',
            theme: 'dark',
            file: 'src/card.css',
            line: 1,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altB', file: 'src/card.css', line: 1 }],
          },
        ],
      },
    };

    const report = compareTokenFallbackSelectionDrift(input);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]?.theme).toBe('dark');
    expect(report.findings[0]?.classification).toBe('fallback-substituted');
  });

  it('keeps primary loss, restored primaries, and exhausted chains distinct from substitution', () => {
    const input: TokenFallbackSelectionDriftInput = {
      base: {
        themes: [lightTheme([{ key: 'primaryOk' }, { key: 'alt' }])],
        usages: [
          {
            id: 'lost-to-fallback',
            theme: 'light',
            file: 'src/a.css',
            line: 1,
            key: 'primaryOk',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 1 }],
          },
          {
            id: 'lost-to-exhausted',
            theme: 'light',
            file: 'src/a.css',
            line: 2,
            key: 'primaryOk',
            fallbacks: [{ kind: 'reference', key: 'absent', file: 'src/a.css', line: 2 }],
          },
          {
            id: 'restored-from-fallback',
            theme: 'light',
            file: 'src/a.css',
            line: 3,
            key: 'restored',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 3 }],
          },
          {
            id: 'restored-from-exhausted',
            theme: 'light',
            file: 'src/a.css',
            line: 4,
            key: 'restored',
            fallbacks: [{ kind: 'reference', key: 'absent', file: 'src/a.css', line: 4 }],
          },
          {
            id: 'fallback-exhausted',
            theme: 'light',
            file: 'src/a.css',
            line: 5,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 5 }],
          },
          {
            id: 'exhausted-recovered',
            theme: 'light',
            file: 'src/a.css',
            line: 6,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'absent', file: 'src/a.css', line: 6 }],
          },
          {
            id: 'unchanged-primary',
            theme: 'light',
            file: 'src/a.css',
            line: 7,
            key: 'primaryOk',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 7 }],
          },
          {
            id: 'only-in-base',
            theme: 'light',
            file: 'src/a.css',
            line: 8,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 8 }],
          },
        ],
      },
      head: {
        themes: [lightTheme([{ key: 'restored' }, { key: 'alt' }])],
        usages: [
          {
            id: 'lost-to-fallback',
            theme: 'light',
            file: 'src/a.css',
            line: 1,
            key: 'primaryOk',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 1 }],
          },
          {
            id: 'lost-to-exhausted',
            theme: 'light',
            file: 'src/a.css',
            line: 2,
            key: 'primaryOk',
            fallbacks: [{ kind: 'reference', key: 'absent', file: 'src/a.css', line: 2 }],
          },
          {
            id: 'restored-from-fallback',
            theme: 'light',
            file: 'src/a.css',
            line: 3,
            key: 'restored',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 3 }],
          },
          {
            id: 'restored-from-exhausted',
            theme: 'light',
            file: 'src/a.css',
            line: 4,
            key: 'restored',
            fallbacks: [{ kind: 'reference', key: 'absent', file: 'src/a.css', line: 4 }],
          },
          {
            id: 'fallback-exhausted',
            theme: 'light',
            file: 'src/a.css',
            line: 5,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'absent', file: 'src/a.css', line: 5 }],
          },
          {
            id: 'exhausted-recovered',
            theme: 'light',
            file: 'src/a.css',
            line: 6,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 6 }],
          },
          {
            id: 'unchanged-primary',
            theme: 'light',
            file: 'src/a.css',
            line: 7,
            key: 'restored',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 7 }],
          },
          {
            id: 'only-in-head',
            theme: 'light',
            file: 'src/a.css',
            line: 9,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 9 }],
          },
        ],
      },
    };

    const report = compareTokenFallbackSelectionDrift(input);
    expect(report.findings.map((finding) => [finding.id, finding.classification])).toEqual([
      ['exhausted-recovered', 'fallback-recovered'],
      ['fallback-exhausted', 'chain-exhausted'],
      ['lost-to-exhausted', 'primary-lost'],
      ['lost-to-fallback', 'primary-lost'],
      ['restored-from-exhausted', 'primary-restored'],
      ['restored-from-fallback', 'primary-restored'],
    ]);
  });

  it('preserves uncertain resolution for unsupported candidates before the winner and incomplete themes', () => {
    const input: TokenFallbackSelectionDriftInput = {
      base: {
        themes: [
          lightTheme([{ key: 'altA' }]),
          { name: 'partial', file: 'themes/partial.json', complete: false, tokens: [] },
        ],
        usages: [
          {
            id: 'unsupported-before-winner',
            theme: 'light',
            file: 'src/u.css',
            line: 10,
            key: 'missing',
            fallbacks: [
              { kind: 'unsupported', file: 'src/u.css', line: 10 },
              { kind: 'reference', key: 'altA', file: 'src/u.css', line: 10 },
            ],
          },
          {
            id: 'partial-theme',
            theme: 'partial',
            file: 'src/u.css',
            line: 11,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/u.css', line: 11 }],
          },
        ],
      },
      head: {
        themes: [
          lightTheme([{ key: 'altA' }, { key: 'altB' }]),
          {
            name: 'partial',
            file: 'themes/partial.json',
            complete: true,
            tokens: [{ key: 'altA' }],
          },
        ],
        usages: [
          {
            id: 'unsupported-before-winner',
            theme: 'light',
            file: 'src/u.css',
            line: 10,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altB', file: 'src/u.css', line: 10 }],
          },
          {
            id: 'partial-theme',
            theme: 'partial',
            file: 'src/u.css',
            line: 11,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/u.css', line: 11 }],
          },
        ],
      },
    };

    const report = compareTokenFallbackSelectionDrift(input);
    expect(report.findings).toEqual([
      {
        classification: 'uncertain',
        theme: 'light',
        id: 'unsupported-before-winner',
        base: {
          status: 'uncertain',
          themeFile: 'themes/light.json',
          file: 'src/u.css',
          line: 10,
          key: 'missing',
          fallbackIndex: 0,
          sourceFile: 'src/u.css',
          sourceLine: 10,
        },
        head: {
          status: 'fallback',
          themeFile: 'themes/light.json',
          file: 'src/u.css',
          line: 10,
          key: 'missing',
          fallbackIndex: 0,
          sourceFile: 'src/u.css',
          sourceLine: 10,
          reference: 'altB',
        },
      },
      {
        classification: 'uncertain',
        theme: 'partial',
        id: 'partial-theme',
        base: {
          status: 'uncertain',
          themeFile: 'themes/partial.json',
          file: 'src/u.css',
          line: 11,
          key: 'missing',
        },
        head: {
          status: 'fallback',
          themeFile: 'themes/partial.json',
          file: 'src/u.css',
          line: 11,
          key: 'missing',
          fallbackIndex: 0,
          sourceFile: 'src/u.css',
          sourceLine: 11,
          reference: 'altA',
        },
      },
    ]);
  });

  it('rejects duplicate usage identities within the same revision', () => {
    const baseRev: TokenFallbackDriftRevision = {
      themes: [lightTheme([{ key: 'altA' }])],
      usages: [
        {
          id: 'dup',
          theme: 'light',
          file: 'src/a.css',
          line: 1,
          key: 'missing',
          fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/a.css', line: 1 }],
        },
        {
          id: 'dup',
          theme: 'light',
          file: 'src/a.css',
          line: 2,
          key: 'missing',
          fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/a.css', line: 2 }],
        },
      ],
    };
    const cleanRev: TokenFallbackDriftRevision = {
      themes: [lightTheme([{ key: 'altA' }])],
      usages: [
        {
          id: 'dup',
          theme: 'light',
          file: 'src/a.css',
          line: 1,
          key: 'missing',
          fallbacks: [{ kind: 'reference', key: 'altA', file: 'src/a.css', line: 1 }],
        },
      ],
    };

    expect(() => compareTokenFallbackSelectionDrift({ base: baseRev, head: cleanRev })).toThrow(
      'duplicate usage identity',
    );
    expect(() => compareTokenFallbackSelectionDrift({ base: cleanRev, head: baseRev })).toThrow(
      'duplicate usage identity',
    );
  });

  it('rejects invalid input and produces deterministic output regardless of order', () => {
    expect(() =>
      compareTokenFallbackSelectionDrift({
        base: { themes: [], usages: [] },
        head: {
          themes: [lightTheme([{ key: 'alt' }])],
          usages: [
            {
              id: '  ',
              theme: 'light',
              file: 'src/a.css',
              line: 1,
              key: 'missing',
              fallbacks: [{ kind: 'reference', key: 'alt', file: 'src/a.css', line: 1 }],
            },
          ],
        },
      }),
    ).toThrow('invalid label');

    const input: TokenFallbackSelectionDriftInput = {
      base: {
        themes: [lightTheme([{ key: 'a' }, { key: 'b' }])],
        usages: [
          {
            id: 'z',
            theme: 'light',
            file: 'src/a.css',
            line: 1,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'a', file: 'src/a.css', line: 1 }],
          },
          {
            id: 'a',
            theme: 'light',
            file: 'src/a.css',
            line: 2,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'a', file: 'src/a.css', line: 2 }],
          },
        ],
      },
      head: {
        themes: [lightTheme([{ key: 'a' }, { key: 'b' }])],
        usages: [
          {
            id: 'a',
            theme: 'light',
            file: 'src/a.css',
            line: 2,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'b', file: 'src/a.css', line: 2 }],
          },
          {
            id: 'z',
            theme: 'light',
            file: 'src/a.css',
            line: 1,
            key: 'missing',
            fallbacks: [{ kind: 'reference', key: 'b', file: 'src/a.css', line: 1 }],
          },
        ],
      },
    };
    const first = compareTokenFallbackSelectionDrift(input);
    const reversed = compareTokenFallbackSelectionDrift({
      base: { ...input.base, usages: [...input.base.usages].reverse() },
      head: { ...input.head, usages: [...input.head.usages].reverse() },
    });
    expect(reversed).toEqual(first);
    expect(first.findings.map((finding) => finding.id)).toEqual(['a', 'z']);
  });
});
