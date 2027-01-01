import { describe, expect, it } from 'vitest';
import { compareLockReadWriteDowngrades } from '../src/lock-read-write-downgrade.js';

const loc = (line: number) => ({ file: 'src/cache.ts', line, column: 3 });
const event = (
  id: string,
  kind: 'downgrade' | 'acquire-exclusive' | 'acquire-shared' | 'release' | 'read' | 'write',
  next: string[],
  line: number,
  extra: Record<string, string> = {},
) => ({ id, kind, next, location: loc(line), ...extra });
const trace = (...events: ReturnType<typeof event>[]) => ({ complete: true, events });
const args = (before: ReturnType<typeof trace>, after: ReturnType<typeof trace>) => ({
  before,
  after,
});

describe('lock read/write after downgrade', () => {
  it('finds a newly reachable protected write with a deterministic source-linked witness', () => {
    const before = trace(
      event('d', 'downgrade', ['end'], 10, { guardId: 'g' }),
      event('end', 'release', [], 99, { guardId: 'g' }),
    );
    const after = trace(
      event('d', 'downgrade', ['w'], 10, { guardId: 'g' }),
      event('w', 'write', ['end'], 20, { guardId: 'g', stateId: 's' }),
      event('end', 'release', [], 99, { guardId: 'g' }),
    );
    expect(compareLockReadWriteDowngrades(args(before, after)).findings).toMatchObject([
      {
        guardId: 'g',
        stateId: 's',
        location: loc(20),
        witness: [loc(10), loc(20)],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles an early-return branch after downgrade', () => {
    const before = trace(
      event('d', 'downgrade', ['return'], 1, { guardId: 'g' }),
      event('return', 'release', [], 2, { guardId: 'g' }),
    );
    const after = trace(
      event('d', 'downgrade', ['return', 'w'], 1, { guardId: 'g' }),
      event('return', 'release', [], 2, { guardId: 'g' }),
      event('w', 'write', [], 3, { guardId: 'g', stateId: 's' }),
    );
    expect(compareLockReadWriteDowngrades(args(before, after)).findings).toMatchObject([
      { location: loc(3) },
    ]);
  });

  it('does not report reads and stops the shared interval on exclusive reacquisition or release', () => {
    const make = (kind: 'read' | 'write', mid: ReturnType<typeof event>) =>
      trace(
        event('d', 'downgrade', ['mid'], 1, { guardId: 'g' }),
        mid,
        event('end', 'release', [], 4, { guardId: 'g' }),
      );
    const before = make('write', event('w', 'read', ['end'], 2, { guardId: 'g', stateId: 's' }));
    const read = make('read', event('w', 'read', ['end'], 2, { guardId: 'g', stateId: 's' }));
    expect(compareLockReadWriteDowngrades(args(before, read)).findings).toEqual([]);
    const reacquired = trace(
      event('d', 'downgrade', ['a'], 1, { guardId: 'g' }),
      event('a', 'acquire-exclusive', ['w'], 2, { guardId: 'g' }),
      event('w', 'write', ['end'], 3, { guardId: 'g', stateId: 's' }),
      event('end', 'release', [], 4, { guardId: 'g' }),
    );
    expect(compareLockReadWriteDowngrades(args(before, reacquired)).findings).toEqual([]);
  });

  it('does not conflate unrelated guards and handles branch/loop paths deterministically', () => {
    const base = trace(
      event('d', 'downgrade', ['end'], 1, { guardId: 'g' }),
      event('end', 'release', [], 5, { guardId: 'g' }),
    );
    const unrelated = trace(
      event('d', 'downgrade', ['w'], 1, { guardId: 'g' }),
      event('w', 'write', ['end'], 2, { guardId: 'other', stateId: 's' }),
      event('end', 'release', [], 5, { guardId: 'g' }),
    );
    expect(compareLockReadWriteDowngrades(args(base, unrelated)).findings).toEqual([]);
    const loop = trace(
      event('d', 'downgrade', ['loop'], 1, { guardId: 'g' }),
      event('loop', 'read', ['loop', 'w'], 2, { guardId: 'g', stateId: 's' }),
      event('w', 'write', ['loop'], 3, { guardId: 'g', stateId: 's' }),
    );
    expect(compareLockReadWriteDowngrades(args(base, loop)).findings).toMatchObject([
      { location: loc(3) },
    ]);
  });

  it('keeps an unchanged existing problem out of newly affected findings', () => {
    const existing = trace(
      event('d', 'downgrade', ['w'], 1, { guardId: 'g' }),
      event('w', 'write', ['end'], 2, { guardId: 'g', stateId: 's' }),
      event('end', 'release', [], 3, { guardId: 'g' }),
    );
    expect(compareLockReadWriteDowngrades(args(existing, existing)).findings).toEqual([]);
  });

  it('returns inconclusive when graph or ownership coverage is unknown', () => {
    const prior = trace(
      event('d', 'downgrade', ['w'], 1, { guardId: 'g' }),
      event('w', 'write', [], 2, { guardId: 'g', stateId: 's' }),
    );
    const result = compareLockReadWriteDowngrades({
      before: prior,
      after: { ...prior, complete: false },
    });
    expect(result.inconclusive.length).toBeGreaterThan(0);
    expect(result.findings).toEqual([]);
  });
});
