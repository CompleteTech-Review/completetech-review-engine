import { describe, expect, it } from 'vitest';
import { compareComplexity } from '../src/complexity-delta.js';

const observation = (
  identity: string,
  name: string,
  file: string,
  line: number,
  value: number,
) => ({ identity, name, file, line, value });
const snapshot = (version: string, observations: ReturnType<typeof observation>[]) => ({
  metric: 'cyclomatic-complexity',
  version,
  observations,
});
const compare = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  compareComplexity({ before, after });

describe('offline complexity delta', () => {
  it('matches stable function identities across line movement and reports signed changes', () => {
    expect(
      compare(
        snapshot('perflens-normalizer@1', [observation('src/a.ts#f', 'f', 'src/a.ts', 8, 9)]),
        snapshot('perflens-normalizer@1', [observation('src/a.ts#f', 'f', 'src/a.ts', 42, 5)]),
      ).functions,
    ).toEqual([
      {
        identity: 'src/a.ts#f',
        name: 'f',
        status: 'measured',
        before: 9,
        after: 5,
        change: -4,
      },
    ]);
  });

  it('keeps same names in different files distinct and reports new and missing functions', () => {
    expect(
      compare(
        snapshot('v1', [
          observation('src/one.ts#run', 'run', 'src/one.ts', 1, 4),
          observation('src/removed.ts#gone', 'gone', 'src/removed.ts', 3, 2),
        ]),
        snapshot('v1', [
          observation('src/one.ts#run', 'run', 'src/one.ts', 18, 7),
          observation('src/two.ts#run', 'run', 'src/two.ts', 6, 3),
        ]),
      ).functions,
    ).toEqual([
      {
        identity: 'src/one.ts#run',
        name: 'run',
        status: 'measured',
        before: 4,
        after: 7,
        change: 3,
      },
      {
        identity: 'src/removed.ts#gone',
        name: 'gone',
        status: 'missing',
        before: 2,
        after: null,
        change: null,
      },
      {
        identity: 'src/two.ts#run',
        name: 'run',
        status: 'new',
        before: null,
        after: 3,
        change: null,
      },
    ]);
  });

  it('rejects mismatched metric identity or measurement version', () => {
    const before = snapshot('v1', []);
    expect(() =>
      compare(before, { ...snapshot('v1', []), metric: 'cognitive-complexity' }),
    ).toThrow('incompatible complexity measurements');
    expect(() => compare(before, snapshot('v2', []))).toThrow(
      'incompatible complexity measurements',
    );
  });

  it('rejects invalid counts, duplicate identities, and malformed observations', () => {
    for (const value of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(() =>
        compare(snapshot('v1', [observation('f', 'f', 'src/a.ts', 1, value)]), snapshot('v1', [])),
      ).toThrow('invalid complexity observations');
    }
    expect(() =>
      compare(
        snapshot('v1', [
          observation('f', 'f', 'src/a.ts', 1, 2),
          observation('f', 'g', 'src/b.ts', 2, 3),
        ]),
        snapshot('v1', []),
      ),
    ).toThrow('invalid complexity observations');
    expect(() =>
      compare(snapshot('v1', [observation('f', 'f', '../private', 1, 2)]), snapshot('v1', [])),
    ).toThrow('invalid complexity observations');
    expect(() =>
      compare(snapshot('v1', [observation('f', 'f', 'src/a.ts', 0, 2)]), snapshot('v1', [])),
    ).toThrow('invalid complexity observations');
  });

  it('is deterministic for reordered snapshots and observations', () => {
    const before = snapshot('v1', [
      observation('b', 'b', 'src/b.ts', 3, 2),
      observation('a', 'a', 'src/a.ts', 1, 4),
    ]);
    const after = snapshot('v1', [
      observation('c', 'c', 'src/c.ts', 1, 1),
      observation('a', 'a', 'src/a.ts', 9, 5),
      observation('b', 'b', 'src/b.ts', 7, 1),
    ]);
    const expected = compare(before, after);
    expect(
      compare(
        { ...before, observations: [...before.observations].reverse() },
        {
          ...after,
          observations: [...after.observations].reverse(),
        },
      ),
    ).toEqual(expected);
  });
});
