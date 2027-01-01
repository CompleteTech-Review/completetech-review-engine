import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceResidueOverlaps,
  type MigrationSequenceResidueOverlapInput,
  type SequenceCycleMode,
  type SequenceDefinition,
  type SequenceIdentity,
} from '../src/migration-sequence-residue-overlap.js';

const source = { path: 'migrations/040_residue_sequences.sql', line: 10 };

const seq = (
  schema: string,
  name: string,
  options: {
    keySpace?: string;
    increment?: string;
    incrementUnknown?: boolean;
    start?: string;
    minValue?: string;
    maxValue?: string;
    cycle?: SequenceCycleMode;
  } = {},
): SequenceDefinition => ({
  schema,
  name,
  ...(options.keySpace !== undefined ? { keySpace: options.keySpace } : {}),
  increment: options.incrementUnknown
    ? { kind: 'unknown' }
    : { kind: 'integer', value: options.increment ?? '1' },
  ...(options.start !== undefined ? { start: options.start } : {}),
  ...(options.minValue !== undefined ? { minValue: options.minValue } : {}),
  ...(options.maxValue !== undefined ? { maxValue: options.maxValue } : {}),
  cycle: options.cycle ?? 'no-cycle',
});

const input = (
  before: readonly SequenceDefinition[],
  after: readonly SequenceDefinition[],
  renames: readonly { from: SequenceIdentity; to: SequenceIdentity }[] = [],
  sources = [source],
): MigrationSequenceResidueOverlapInput => ({
  before: { complete: true, sequences: before },
  after: { complete: true, sequences: after },
  renames,
  sources,
});

describe('migration sequence residue overlap comparison', () => {
  it('stays quiet for disjoint odd and even streams with overlapping ranges', () => {
    const odd = seq('app', 'odd_seq', {
      keySpace: 'orders.id',
      start: '1',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });
    const even = seq('app', 'even_seq', {
      keySpace: 'orders.id',
      start: '2',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });

    const result = compareMigrationSequenceResidueOverlaps(input([odd, even], [odd, even]));
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('detects newly overlapping reachable values when a start shifts into an overlapping range', () => {
    const odd = seq('app', 'odd_seq', {
      keySpace: 'orders.id',
      start: '1',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });
    const evenBefore = seq('app', 'even_seq', {
      keySpace: 'orders.id',
      start: '2',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });
    const shiftedAfter = seq('app', 'even_seq', {
      keySpace: 'orders.id',
      start: '5',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });

    const result = compareMigrationSequenceResidueOverlaps(
      input([evenBefore, odd], [shiftedAfter, odd]),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'sequence-residue-overlap-introduced',
        assessment: 'possible-overlap-only',
        keySpace: 'orders.id',
        sequences: [
          { schema: 'app', name: 'even_seq' },
          { schema: 'app', name: 'odd_seq' },
        ],
        firstSharedValue: '5',
        rangeAlreadyOverlapped: true,
        before: [
          { start: '2', increment: '2', minValue: '1', maxValue: '100' },
          { start: '1', increment: '2', minValue: '1', maxValue: '100' },
        ],
        after: [
          { start: '5', increment: '2', minValue: '1', maxValue: '100' },
          { start: '1', increment: '2', minValue: '1', maxValue: '100' },
        ],
        sources: [source],
      },
    ]);
  });

  it('computes the first shared value for unequal strides without enumerating values', () => {
    const aBefore = seq('app', 'a_seq', {
      keySpace: 'ledger.id',
      start: '1',
      increment: '6',
      minValue: '1',
      maxValue: '1000',
    });
    const bBefore = seq('app', 'b_seq', {
      keySpace: 'ledger.id',
      start: '4',
      increment: '6',
      minValue: '1',
      maxValue: '1000',
    });
    const bAfter = seq('app', 'b_seq', {
      keySpace: 'ledger.id',
      start: '4',
      increment: '10',
      minValue: '1',
      maxValue: '1000',
    });

    // a: 1, 7, 13, 19, 25, ... (1 mod 6)
    // bAfter: 4, 14, 24, 34, ... (4 mod 10)
    // gcd(6, 10) = 2, delta = 3 -> no solution!
    const stillDisjoint = compareMigrationSequenceResidueOverlaps(
      input([aBefore, bBefore], [aBefore, bAfter]),
    );
    expect(stillDisjoint.diagnostics).toEqual([]);
    expect(stillDisjoint.inconclusive).toEqual([]);

    // Now change bAfter increment to 5: 4, 9, 14, 19, ...
    // First shared value with 1 + 6k is 19.
    const bAfterMeet = seq('app', 'b_seq', {
      keySpace: 'ledger.id',
      start: '4',
      increment: '5',
      minValue: '1',
      maxValue: '1000',
    });
    const overlap = compareMigrationSequenceResidueOverlaps(
      input([aBefore, bBefore], [aBefore, bAfterMeet]),
    );
    expect(overlap.inconclusive).toEqual([]);
    expect(overlap.diagnostics).toHaveLength(1);
    expect(overlap.diagnostics[0]?.firstSharedValue).toBe('19');
    expect(overlap.diagnostics[0]?.rangeAlreadyOverlapped).toBe(true);
  });

  it('ignores a common value that lies beyond the upper bound', () => {
    const a = seq('app', 'a_seq', {
      keySpace: 'events.id',
      start: '1',
      increment: '3',
      minValue: '1',
      maxValue: '24',
    });
    const bBefore = seq('app', 'b_seq', {
      keySpace: 'events.id',
      start: '2',
      increment: '3',
      minValue: '1',
      maxValue: '24',
    });
    const bAfter = seq('app', 'b_seq', {
      keySpace: 'events.id',
      start: '20',
      increment: '5',
      minValue: '1',
      maxValue: '24',
    });

    // 1 + 3k and 20 + 5m first share 25, which exceeds maxValue 24.
    const outOfRange = compareMigrationSequenceResidueOverlaps(input([a, bBefore], [a, bAfter]));
    expect(outOfRange.diagnostics).toEqual([]);
    expect(outOfRange.inconclusive).toEqual([]);

    // Raising maxValue to 25 brings the shared value into range.
    const aRaised = { ...a, maxValue: '25' };
    const bRaised = { ...bAfter, maxValue: '25' };
    const inRange = compareMigrationSequenceResidueOverlaps(
      input([a, bBefore], [aRaised, bRaised]),
    );
    expect(inRange.diagnostics).toHaveLength(1);
    expect(inRange.diagnostics[0]?.firstSharedValue).toBe('25');
  });

  it('uses exact BigInt arithmetic for very large integers', () => {
    const base = '9007199254740993';
    const max = '900719925474099300000';
    const aBefore = seq('app', 'big_a', {
      keySpace: 'big.id',
      start: base,
      increment: '1000000007',
      minValue: base,
      maxValue: max,
    });
    const bBefore = seq('app', 'big_b', {
      keySpace: 'big.id',
      start: '9007199254740994',
      increment: '1000000007',
      minValue: base,
      maxValue: max,
    });
    const bAfter = seq('app', 'big_b', {
      keySpace: 'big.id',
      start: '9007199254740994',
      increment: '1000000009',
      minValue: base,
      maxValue: max,
    });

    const result = compareMigrationSequenceResidueOverlaps(
      input([aBefore, bBefore], [aBefore, bAfter]),
    );
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toHaveLength(1);
    const shared = BigInt(result.diagnostics[0]!.firstSharedValue);
    expect((shared - BigInt(base)) % 1000000007n).toBe(0n);
    expect((shared - 9007199254740994n) % 1000000009n).toBe(0n);
    expect(shared).toBeGreaterThanOrEqual(9007199254740994n);
    expect(shared).toBeLessThanOrEqual(BigInt(max));
  });

  it('does not report pre-existing reachable overlap', () => {
    const aBefore = seq('app', 'a_seq', {
      keySpace: 'users.id',
      start: '1',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });
    const bBefore = seq('app', 'b_seq', {
      keySpace: 'users.id',
      start: '1',
      increment: '3',
      minValue: '1',
      maxValue: '100',
    });
    const bAfter = seq('app', 'b_seq', {
      keySpace: 'users.id',
      start: '3',
      increment: '3',
      minValue: '1',
      maxValue: '100',
    });

    const result = compareMigrationSequenceResidueOverlaps(
      input([aBefore, bBefore], [aBefore, bAfter]),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('ignores sequences in separate key spaces or without a key space', () => {
    const a = seq('app', 'a_seq', {
      keySpace: 'orders.id',
      start: '1',
      increment: '1',
      minValue: '1',
      maxValue: '100',
    });
    const b = seq('app', 'b_seq', {
      keySpace: 'invoices.id',
      start: '1',
      increment: '1',
      minValue: '1',
      maxValue: '100',
    });
    const unassigned = seq('app', 'unassigned_seq', {
      start: '1',
      increment: '1',
      minValue: '1',
      maxValue: '100',
    });

    const result = compareMigrationSequenceResidueOverlaps(input([], [a, b, unassigned]));
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('tracks explicit one-to-one renames and produces deterministic ordering', () => {
    const oldA = seq('app', 'old_a', {
      keySpace: 'orders.id',
      start: '1',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });
    const oldB = seq('app', 'old_b', {
      keySpace: 'orders.id',
      start: '2',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });
    const newA = seq('app', 'new_a', {
      keySpace: 'orders.id',
      start: '1',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });
    const newB = seq('app', 'new_b', {
      keySpace: 'orders.id',
      start: '1',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });

    const first = compareMigrationSequenceResidueOverlaps(
      input(
        [oldB, oldA],
        [newB, newA],
        [
          { from: { schema: 'app', name: 'old_a' }, to: { schema: 'app', name: 'new_a' } },
          { from: { schema: 'app', name: 'old_b' }, to: { schema: 'app', name: 'new_b' } },
        ],
        [
          { path: 'migrations/050.sql', line: 2 },
          { path: 'migrations/010.sql', line: 8 },
        ],
      ),
    );
    const second = compareMigrationSequenceResidueOverlaps(
      input(
        [oldA, oldB],
        [newA, newB],
        [
          { from: { schema: 'app', name: 'old_b' }, to: { schema: 'app', name: 'new_b' } },
          { from: { schema: 'app', name: 'old_a' }, to: { schema: 'app', name: 'new_a' } },
        ],
        [
          { path: 'migrations/010.sql', line: 8 },
          { path: 'migrations/050.sql', line: 2 },
        ],
      ),
    );
    expect(first).toEqual(second);
    expect(first.diagnostics).toHaveLength(1);
    expect(first.diagnostics[0]?.firstSharedValue).toBe('1');
    expect(first.diagnostics[0]?.rangeAlreadyOverlapped).toBe(true);
    expect(first.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/010.sql', line: 8 },
      { path: 'migrations/050.sql', line: 2 },
    ]);
  });

  it('marks incomplete inventories and unsupported sequence definitions inconclusive', () => {
    const valid = seq('app', 'valid', {
      keySpace: 'k',
      start: '1',
      increment: '2',
      minValue: '1',
      maxValue: '100',
    });

    const incomplete = compareMigrationSequenceResidueOverlaps({
      ...input([valid], [valid]),
      after: { complete: false, sequences: [valid] },
    });
    expect(incomplete.diagnostics).toEqual([]);
    expect(incomplete.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);

    const cases: Array<{ after: SequenceDefinition; reason: string }> = [
      {
        after: seq('app', 'other', {
          keySpace: 'k',
          start: '1',
          increment: '2',
          minValue: '1',
          maxValue: '100',
          cycle: 'cycle',
        }),
        reason: 'unsupported-cycle-mode',
      },
      {
        after: seq('app', 'other', {
          keySpace: 'k',
          start: '1',
          increment: '2',
          minValue: '1',
          maxValue: '100',
          cycle: 'unknown',
        }),
        reason: 'unknown-cycle-mode',
      },
      {
        after: seq('app', 'other', {
          keySpace: 'k',
          start: '1',
          incrementUnknown: true,
          minValue: '1',
          maxValue: '100',
        }),
        reason: 'unknown-increment',
      },
      {
        after: seq('app', 'other', {
          keySpace: 'k',
          start: '10',
          increment: '-2',
          minValue: '1',
          maxValue: '100',
        }),
        reason: 'unsupported-direction',
      },
      {
        after: seq('app', 'other', {
          keySpace: 'k',
          start: '1',
          increment: '2',
          minValue: '1',
        }),
        reason: 'incomplete-bounds',
      },
      {
        after: seq('app', 'other', {
          keySpace: 'k',
          start: '150',
          increment: '2',
          minValue: '1',
          maxValue: '100',
        }),
        reason: 'unsupported-start-outside-bounds',
      },
    ];

    for (const testCase of cases) {
      const result = compareMigrationSequenceResidueOverlaps(
        input([valid], [valid, testCase.after]),
      );
      expect(result.diagnostics).toEqual([]);
      expect(result.inconclusive).toEqual([
        {
          code: 'inconclusive',
          reason: testCase.reason,
          keySpace: 'k',
          sequences: [
            { schema: 'app', name: 'other' },
            { schema: 'app', name: 'valid' },
          ],
        },
      ]);
    }
  });

  it('bounds pair counts and marks overflow inconclusive', () => {
    // 142 sequences in one key space yield 142 * 141 / 2 = 10,011 pairs (> 10,000 limit).
    const crowded = Array.from({ length: 142 }, (_, i) =>
      seq('app', `seq_${String(i).padStart(3, '0')}`, {
        keySpace: 'crowded.id',
        start: String(i * 2 + 1),
        increment: '1000',
        minValue: '1',
        maxValue: '1000000',
      }),
    );

    const result = compareMigrationSequenceResidueOverlaps(input(crowded, crowded));
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'pair-limit-exceeded',
        keySpace: 'crowded.id',
      },
    ]);
  });

  it('rejects malformed integer strings, inverted bounds, duplicates and bad sources', () => {
    expect(() =>
      compareMigrationSequenceResidueOverlaps(
        input(
          [],
          [
            seq('app', 'bad', {
              keySpace: 'k',
              start: '+1',
              increment: '1',
              minValue: '1',
              maxValue: '10',
            }),
          ],
        ),
      ),
    ).toThrow('invalid sequence metadata');

    expect(() =>
      compareMigrationSequenceResidueOverlaps(
        input(
          [],
          [
            seq('app', 'bad', {
              keySpace: 'k',
              start: '1',
              increment: '0',
              minValue: '1',
              maxValue: '10',
            }),
          ],
        ),
      ),
    ).toThrow('invalid sequence increment');

    expect(() =>
      compareMigrationSequenceResidueOverlaps(
        input(
          [],
          [
            seq('app', 'bad', {
              keySpace: 'k',
              start: '1',
              increment: '1',
              minValue: '20',
              maxValue: '10',
            }),
          ],
        ),
      ),
    ).toThrow('invalid sequence metadata');

    const dup = seq('app', 'dup', {
      keySpace: 'k',
      start: '1',
      increment: '1',
      minValue: '1',
      maxValue: '10',
    });
    expect(() => compareMigrationSequenceResidueOverlaps(input([dup, dup], []))).toThrow(
      'invalid inventory',
    );

    expect(() =>
      compareMigrationSequenceResidueOverlaps(
        input([], [], [], [{ path: '../escape.sql', line: 1 }]),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationSequenceResidueOverlaps(input([], [], [], [source, source])),
    ).toThrow('invalid source');
  });
});
