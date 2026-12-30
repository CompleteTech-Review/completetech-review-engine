import { describe, expect, it } from 'vitest';
import { compareCloneBlockGrowth } from '../src/clone-block-growth.js';

const settings = {
  toolName: 'jscpd',
  toolVersion: '4.0.0',
  settingsFingerprint: 'sha256:abc',
} as const;
const block = (path: string, start: number, end: number) => ({ path, start, end });
const occurrence = (
  occurrenceId: string,
  first: ReturnType<typeof block>,
  second: ReturnType<typeof block>,
  changedFiles: string[] = [],
) => ({ occurrenceId, pair: { first, second }, changedFiles });
const snapshot = (
  occurrences: ReturnType<typeof occurrence>[],
  coverage: 'complete' | 'unavailable' = 'complete',
) => ({
  settings,
  coverage,
  occurrences,
});

describe('clone block growth', () => {
  it('canonicalizes reversed endpoints and reports growth with head changed-file attribution', () => {
    const result = compareCloneBlockGrowth({
      base: snapshot([occurrence('pair-1', block('a.ts', 10, 14), block('b.ts', 30, 34))]),
      head: snapshot([
        occurrence('pair-1', block('b.ts', 40, 46), block('a.ts', 20, 26), ['a.ts']),
      ]),
    });
    expect(result).toEqual({
      status: 'comparable',
      observations: [
        {
          occurrenceId: 'pair-1',
          status: 'growth',
          first: { path: 'a.ts', baseLines: 5, headLines: 7, change: 2 },
          second: { path: 'b.ts', baseLines: 5, headLines: 7, change: 2 },
          changedFiles: ['a.ts'],
        },
      ],
    });
  });

  it('keeps distinct pairs between the same files and classifies shrinkage', () => {
    const base = snapshot([
      occurrence('one', block('a.ts', 1, 5), block('b.ts', 10, 14)),
      occurrence('two', block('a.ts', 20, 29), block('b.ts', 30, 39)),
    ]);
    const head = snapshot([
      occurrence('two', block('b.ts', 31, 36), block('a.ts', 21, 26)),
      occurrence('one', block('a.ts', 2, 6), block('b.ts', 11, 15)),
    ]);
    expect(
      compareCloneBlockGrowth({ base, head }).observations.map(({ occurrenceId, status }) => [
        occurrenceId,
        status,
      ]),
    ).toEqual([
      ['one', 'unchanged'],
      ['two', 'shrinkage'],
    ]);
  });

  it('treats a clone moved by insertion above it as unchanged', () => {
    const result = compareCloneBlockGrowth({
      base: snapshot([occurrence('moved', block('a.ts', 10, 19), block('b.ts', 40, 49))]),
      head: snapshot([occurrence('moved', block('a.ts', 110, 119), block('b.ts', 140, 149))]),
    });
    expect(result.observations[0]?.status).toBe('unchanged');
  });

  it('omits first appearances and removals and reports unavailable coverage as incomparable', () => {
    const result = compareCloneBlockGrowth({
      base: snapshot([occurrence('removed', block('a.ts', 1, 4), block('b.ts', 5, 8))]),
      head: snapshot([occurrence('new', block('a.ts', 1, 4), block('b.ts', 5, 8))], 'unavailable'),
    });
    expect(result).toEqual({
      status: 'incomparable',
      reason: 'missing-coverage',
      observations: [],
    });
    expect(
      compareCloneBlockGrowth({
        base: snapshot([occurrence('removed', block('a.ts', 1, 4), block('b.ts', 5, 8))]),
        head: snapshot([occurrence('new', block('a.ts', 1, 4), block('b.ts', 5, 8))]),
      }).observations,
    ).toEqual([]);
  });

  it('rejects mismatched settings, inconsistent pair identities, malformed snapshots and excess pairs', () => {
    expect(
      compareCloneBlockGrowth({
        base: snapshot([occurrence('x', block('a.ts', 1, 2), block('b.ts', 3, 4))]),
        head: { ...snapshot([]), settings: { ...settings, settingsFingerprint: 'sha256:other' } },
      }),
    ).toMatchObject({ status: 'incomparable', reason: 'detector-settings-mismatch' });
    expect(() =>
      compareCloneBlockGrowth({
        base: snapshot([
          occurrence('x', block('a.ts', 1, 2), block('b.ts', 3, 4)),
          occurrence('x', block('c.ts', 5, 6), block('d.ts', 7, 8)),
        ]),
        head: snapshot([]),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareCloneBlockGrowth({
        base: snapshot([occurrence('x', block('a.ts', 1, 2), block('b.ts', 3, 4))]),
        head: snapshot([
          occurrence('x', block('a.ts', 1, 3), block('b.ts', 3, 4)),
          occurrence('x', block('c.ts', 5, 6), block('d.ts', 7, 8)),
        ]),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareCloneBlockGrowth({
        base: snapshot([occurrence('x', block('a.ts', 1, 2), block('b.ts', 3, 5))]),
        head: snapshot([]),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      compareCloneBlockGrowth({
        base: snapshot(new Array(2001)),
        head: snapshot([]),
      }),
    ).toThrow('size limit');
  });
});
