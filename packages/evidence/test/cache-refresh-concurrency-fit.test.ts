import { describe, expect, it } from 'vitest';
import { compareCacheRefreshConcurrencyFit } from '../src/cache-refresh-concurrency-fit.js';

const pool = (id: string, concurrency: number, waveDurationSeconds: number | null) => ({
  id,
  concurrency,
  waveDurationSeconds,
});
const window = (
  poolId: string,
  id: string,
  expiresInSeconds: number,
  groups: { id: string; keyCount: number; file?: string }[],
) => ({
  poolId,
  id,
  expiresInSeconds,
  groups: groups.map(({ id: groupId, keyCount, file = `${groupId}.yaml` }) => ({
    id: groupId,
    keyCount,
    source: { file },
  })),
});

const run = (pools: unknown[], windows: unknown[]) =>
  compareCacheRefreshConcurrencyFit({ pools, windows }).observations;

describe('offline cache refresh concurrency fit', () => {
  it('detects separately fitting groups that exceed their shared pool window', () => {
    const observations = run(
      [pool('workers', 2, 10)],
      [
        window('workers', 'expiry-1', 10, [
          { id: 'a', keyCount: 2 },
          { id: 'b', keyCount: 2 },
        ]),
      ],
    );
    expect(observations).toEqual([
      expect.objectContaining({
        code: 'shortfall',
        totalKeys: 4,
        requiredWaves: 2,
        availableWaves: 1,
        shortfallKeys: 2,
        groups: [
          { id: 'a', keyCount: 2, file: 'a.yaml' },
          { id: 'b', keyCount: 2, file: 'b.yaml' },
        ],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('keeps pools and windows independent and accounts for a partial last wave', () => {
    const observations = run(
      [pool('a', 2, 5), pool('b', 2, 5)],
      [
        window('a', 'w', 15, [{ id: 'partial', keyCount: 5 }]),
        window('b', 'w', 5, [{ id: 'other', keyCount: 2 }]),
      ],
    );
    expect(
      observations.map(({ poolId, code, requiredWaves, availableWaves }) => ({
        poolId,
        code,
        requiredWaves,
        availableWaves,
      })),
    ).toEqual([
      { poolId: 'a', code: 'within-capacity', requiredWaves: 3, availableWaves: 3 },
      { poolId: 'b', code: 'within-capacity', requiredWaves: 1, availableWaves: 1 },
    ]);
  });

  it('treats exact completion as fitting and missing duration as inconclusive', () => {
    expect(
      run([pool('p', 3, 4)], [window('p', 'exact', 8, [{ id: 'g', keyCount: 6 }])])[0],
    ).toMatchObject({
      code: 'within-capacity',
      requiredWaves: 2,
      availableWaves: 2,
      shortfallKeys: 0,
    });
    expect(
      run([pool('p', 3, null)], [window('p', 'unknown', 8, [{ id: 'g', keyCount: 6 }])])[0],
    ).toMatchObject({
      code: 'duration-missing',
      totalKeys: 6,
    });
  });

  it('marks an aggregate beyond safe integer precision as unsafe without reporting a projection', () => {
    expect(
      run(
        [pool('p', 1, 1)],
        [
          window('p', 'w', 10, [
            { id: 'a', keyCount: Number.MAX_SAFE_INTEGER },
            { id: 'b', keyCount: 1 },
          ]),
        ],
      )[0],
    ).toMatchObject({ code: 'unsafe-total', groups: [{ id: 'a' }, { id: 'b' }] });
    expect(() =>
      run(
        [pool('p', 1, 1)],
        [window('p', 'w', 10, [{ id: 'a', keyCount: Number.MAX_SAFE_INTEGER + 1 }])],
      ),
    ).toThrow();
  });

  it('rejects duplicate identities, malformed records and oversized inputs', () => {
    expect(() => run([pool('p', 1, 1), pool('p', 2, 1)], [])).toThrow();
    expect(() =>
      run([pool('p', 1, 1)], [window('missing', 'w', 2, [{ id: 'g', keyCount: 1 }])]),
    ).toThrow();
    expect(() =>
      compareCacheRefreshConcurrencyFit({
        pools: [pool('p', 1, 1)],
        windows: [window('p', 'w', 2, [{ id: 'g', keyCount: 1, file: ' ' }])],
      }),
    ).toThrow();
  });
});
