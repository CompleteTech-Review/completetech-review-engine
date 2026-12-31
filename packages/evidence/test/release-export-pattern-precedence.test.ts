import { describe, expect, it } from 'vitest';
import {
  compareReleaseExportPatternPrecedence,
  type CompareReleaseExportPatternPrecedenceInput,
} from '../src/release-export-pattern-precedence.js';

const mapping = (
  subpath: string,
  targetPath: string | null | readonly string[],
  condition = 'import',
) => ({
  subpath,
  condition,
  targetPath,
});
const inventory = (...mappings: ReturnType<typeof mapping>[]) => ({
  packageName: '@demo/lib',
  inventoryComplete: true,
  mappings,
});
const broad = mapping('./*', './dist/*.js');
const narrow = mapping('./tools/*', './tools/*.mjs');
const input = {
  condition: 'import',
  requestedSubpaths: ['./tools/a'],
  base: inventory(broad),
  head: inventory(broad, narrow),
} satisfies CompareReleaseExportPatternPrecedenceInput;

const compare = (overrides: Partial<CompareReleaseExportPatternPrecedenceInput> = {}) =>
  compareReleaseExportPatternPrecedence({ ...input, ...overrides });

describe('release export pattern precedence', () => {
  it('prefers a longer prefix even over a longer key and substitutes nested captures literally', () => {
    const suffix = mapping('./*.component.js', './legacy/*.js');
    const prefix = mapping('./ui/*', './modern/*/copy-*');
    const result = compare({
      requestedSubpaths: ['./ui/icons/$&.component.js', './ui/added', './other.component.js'],
      base: inventory(suffix),
      head: inventory(suffix, prefix),
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      diagnostics: [
        {
          code: 'retargeted',
          packageName: '@demo/lib',
          condition: 'import',
          subpath: './ui/icons/$&.component.js',
          baseKey: './*.component.js',
          headKey: './ui/*',
          baseTargetPath: 'legacy/ui/icons/$&.js',
          headTargetPath: 'modern/icons/$&.component.js/copy-icons/$&.component.js',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('breaks equal prefixes by suffix length and requires a full match with a nonempty capture', () => {
    const short = mapping('./tools/*.js', './short/*');
    const long = mapping('./tools/*.test.js', './long/*');
    const result = compare({
      requestedSubpaths: [
        './tools/a.test.js',
        './tools/.test.js',
        './tools/x.js',
        './tools/a.test.jsx',
      ],
      base: inventory(broad, short),
      head: inventory(short, broad, long),
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'retargeted',
        subpath: './tools/a.test.js',
        baseKey: './tools/*.js',
        headKey: './tools/*.test.js',
        baseTargetPath: 'short/a.test',
        headTargetPath: 'long/a',
      }),
    ]);
  });

  it('gives exact keys priority and distinguishes exclusions from retargets in lexical order', () => {
    const exact = mapping('./tools/a', 'fixed.js');
    const deny = mapping('./tools/b', null);
    const blocked = mapping('./tools/private/*', null);
    const requests = ['./tools/private/c', './tools/b', './tools/a'];
    const head = inventory(blocked, exact, broad, deny, narrow);
    const result = compare({ requestedSubpaths: requests, head });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'retargeted',
        subpath: './tools/a',
        headKey: './tools/a',
        headTargetPath: 'fixed.js',
      }),
      {
        code: 'excluded',
        packageName: '@demo/lib',
        condition: 'import',
        subpath: './tools/b',
        baseKey: './*',
        headKey: './tools/b',
        baseTargetPath: 'dist/tools/b.js',
        headTargetPath: null,
        evidenceLevel: 'static_tool',
      },
      expect.objectContaining({
        code: 'excluded',
        subpath: './tools/private/c',
        headKey: './tools/private/*',
        headTargetPath: null,
      }),
    ]);
    expect(requests[0]).toBe('./tools/private/c');
    expect(
      compare({
        requestedSubpaths: requests.toReversed(),
        head: inventory(...head.mappings.toReversed()),
      }),
    ).toEqual(result);
  });

  it('compares the expanded paths only for supplied requests under one condition', () => {
    const same = mapping('./tools/*', 'dist/tools/*.js');
    const other = mapping('./tools/a', 'common.cjs', 'require');
    const unrequested = mapping('./tools/b', 'special.js');
    const base = inventory(broad, mapping('./*', 'dist/*.cjs', 'require'));
    const head = inventory(...base.mappings, same, other, unrequested);
    expect(compare({ base, head }).diagnostics).toEqual([]);
    expect(compare({ base, head, condition: 'require' }).diagnostics).toEqual([
      expect.objectContaining({
        condition: 'require',
        baseTargetPath: 'dist/tools/a.cjs',
        headTargetPath: 'common.cjs',
      }),
    ]);
    expect(compare({ requestedSubpaths: [] }).diagnostics).toEqual([]);
  });

  it('requires a newly winning key and the original exposed mapping to remain', () => {
    const existing = mapping('./tools/a', 'existing.js');
    const edited = mapping('./tools/a', 'edited.js');
    const excluded = mapping('./tools/*', null);
    for (const [base, head] of [
      [inventory(), inventory(narrow)],
      [inventory(broad), inventory(narrow)],
      [inventory(broad), inventory(mapping('./*', 'other/*'))],
      [inventory(broad), inventory(mapping('./*', 'other/*'), narrow)],
      [inventory(broad), inventory(mapping('./*', 'dist/*.js', 'require'), narrow)],
      [inventory(broad, existing), inventory(broad, narrow, existing)],
      [inventory(broad, existing), inventory(broad, edited)],
      [inventory(broad, excluded), inventory(broad, excluded, existing)],
      [inventory(broad, existing), inventory(broad, narrow)],
    ] as const) {
      expect(compare({ base, head })).toMatchObject({ status: 'complete', diagnostics: [] });
    }
  });

  it('suppresses findings for incomplete inventories and unsupported fallback arrays', () => {
    const fallback = mapping('./tools/a', ['first.js', 'second.js']);
    for (const side of ['base', 'head'] as const) {
      for (const [snapshot, code] of [
        [{ ...input[side], inventoryComplete: false }, 'incomplete-inventory'],
        [inventory(...input[side].mappings, fallback), 'unsupported-fallback'],
      ] as const) {
        expect(
          compare({ [side]: snapshot, requestedSubpaths: ['./tools/a', './tools/b'] }),
        ).toMatchObject({
          status: 'inconclusive',
          diagnostics: [{ code, side, packageName: '@demo/lib', evidenceLevel: 'static_tool' }],
        });
      }
    }
  });

  it('accepts the request and mapping limits and ignores fallbacks for other conditions', () => {
    const requests = Array.from({ length: 1_000 }, (_, i) => './tools/item' + i);
    const mappings = Array.from({ length: 997 }, (_, i) => mapping('./extra' + i, 'extra.js'));
    const head = inventory(...mappings, mapping('./*', ['a', 'b'], 'require'), broad, narrow);
    const result = compare({ requestedSubpaths: requests, head });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1_000);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'retargeted',
      subpath: './tools/item0',
      baseTargetPath: 'dist/tools/item0.js',
      headTargetPath: 'tools/item0.mjs',
    });
  });

  it('rejects malformed, ambiguous and oversized normalized inputs without echoing them', () => {
    for (const overrides of [
      { head: { ...input.head, packageName: 'other' } },
      { head: inventory(broad, broad) },
      { condition: 'bad condition' },
      { requestedSubpaths: ['./tools/a', './tools/a'] },
      { requestedSubpaths: ['./tools/*'] },
      { requestedSubpaths: ['./../a'] },
      { requestedSubpaths: ['./' + 'a'.repeat(511)] },
      { base: inventory(mapping('./*/*', 'dist/*')) },
      { base: inventory(mapping('./x', 'dist/*')) },
      { base: inventory(mapping('./*', '../dist/*')) },
      { base: inventory(mapping('./*', 'dist/node_modules/*')) },
      { base: inventory(mapping('./*', '*'.repeat(100))) },
      { requestedSubpaths: new Array<string>(1) },
      { base: inventory(mapping('./*', 'a'.repeat(513))) },
      { base: inventory(...Array.from({ length: 1001 }, (_, i) => mapping('./x' + i, 'x.js'))) },
      { requestedSubpaths: Array.from({ length: 1001 }, (_, i) => './x' + i) },
    ]) {
      expect(() => compare(overrides)).toThrow(/^invalid normalized input$/);
    }
  });
});
