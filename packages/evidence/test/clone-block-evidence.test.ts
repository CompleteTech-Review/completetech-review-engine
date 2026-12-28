import { describe, expect, it } from 'vitest';
import { correlateCloneBlocks } from '../src/clone-block-evidence.js';

const provenance = { toolName: 'jscpd', toolVersion: '1.0', tier: 0 as const };
const a = { path: 'a.ts', start: 10, end: 20 };
const b = { path: 'b.ts', start: 30, end: 40 };
const changes = [{ path: 'a.ts', lines: [{ start: 15, end: 15 }] }];

describe('clone block evidence', () => {
  it('preserves both ranges, finds interior overlaps and collapses reversed pairs deterministically', () => {
    const pair = { first: a, second: b, snippet: 'never returned' };
    const result = correlateCloneBlocks(
      [pair, { first: b, second: a }],
      changes,
      provenance,
      'executed',
    );
    expect(result).toEqual({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tool: { name: 'jscpd', version: '1.0', tier: 0 },
      diagnostics: [
        {
          code: 'duplicate-block',
          first: { ...a, overlapsChangedLines: true },
          second: { ...b, overlapsChangedLines: false },
        },
      ],
    });
    expect(
      correlateCloneBlocks([{ first: b, second: a }, pair], changes, provenance, 'executed'),
    ).toEqual(result);
    expect(JSON.stringify(result)).not.toContain('never returned');
  });

  it('handles same-file copies, both changed sides, and omits unchanged pairs', () => {
    const c = { path: 'a.ts', start: 30, end: 40 };
    const result = correlateCloneBlocks(
      [
        { first: c, second: a },
        { first: b, second: c },
      ],
      [{ path: 'a.ts', lines: [{ start: 20, end: 30 }] }],
      provenance,
      'executed',
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-block',
        first: { ...a, overlapsChangedLines: true },
        second: { ...c, overlapsChangedLines: true },
      },
      {
        code: 'duplicate-block',
        first: { ...c, overlapsChangedLines: true },
        second: { ...b, overlapsChangedLines: false },
      },
    ]);
    expect(
      correlateCloneBlocks([{ first: a, second: b }], [], provenance, 'executed').diagnostics,
    ).toEqual([]);
  });

  it('does not promote unverified reports and ignores report provenance', () => {
    const pair = { first: a, second: b, source: 'static_tool', evidenceLevel: 'runtime_verified' };
    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      expect(correlateCloneBlocks([pair], changes, provenance, origin)).toMatchObject({
        source: 'model',
        evidenceLevel: 'model_inferred',
      });
    }
  });

  it('rejects invalid ranges, paths, sparse inputs, provenance and changed lines with stable errors', () => {
    for (const bad of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        correlateCloneBlocks(
          [{ first: { ...a, start: bad }, second: b }],
          changes,
          provenance,
          'executed',
        ),
      ).toThrow('Evidence normalization invalid_input');
    }
    for (const first of [
      { ...a, start: 21 },
      { ...a, path: '../a' },
      { ...a, path: '/a' },
    ]) {
      expect(() =>
        correlateCloneBlocks([{ first, second: b }], changes, provenance, 'executed'),
      ).toThrow('Evidence normalization invalid_input');
    }
    expect(() => correlateCloneBlocks(new Array(1), changes, provenance, 'executed')).toThrow(
      'Evidence normalization invalid_input',
    );
    expect(() =>
      correlateCloneBlocks(
        [{ first: a, second: b }],
        [{ path: 'a.ts', lines: [{ start: 4, end: 3 }] }],
        provenance,
        'executed',
      ),
    ).toThrow('Evidence normalization invalid_changed_lines');
    expect(() =>
      correlateCloneBlocks([], changes, { ...provenance, toolName: 'other' }, 'executed'),
    ).toThrow('Evidence normalization invalid_provenance');
    expect(() => correlateCloneBlocks([], changes, provenance, 'invalid' as never)).toThrow(
      'Evidence normalization invalid_input',
    );
    expect(() => correlateCloneBlocks(new Array(2001), changes, provenance, 'executed')).toThrow(
      'Evidence normalization size_limit',
    );
  });
});
