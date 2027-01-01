import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
  compareLoopQueryBatchKeyLocality,
} from '../src/loop-query-batch-key-locality.js';

const site = (overrides: Record<string, unknown> = {}) => ({
  loopIdentity: 'loop/orders',
  siteIdentity: 'read/customer',
  loopName: 'hydrateOrders',
  file: 'src/orders.ts',
  line: 12,
  queryIdentity: 'customer-by-id',
  reuseScope: 'batch-local',
  keys: ['secret-key-alpha', 'secret-key-alpha', 'secret-key-beta', 'secret-key-beta'],
  batchBoundaries: [2, 4],
  ...overrides,
});

const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });

const compare = (before: unknown, after: unknown) =>
  compareLoopQueryBatchKeyLocality({ before: before as never, after: after as never });

describe('loop query batch key locality', () => {
  it('detects newly repeated reads for equal batch sizes with different grouping without leaking keys', () => {
    const result = compare(
      snapshot(site()),
      snapshot(
        site({
          file: 'src/orders-refactored.ts',
          line: 44,
          keys: ['secret-key-alpha', 'secret-key-beta', 'secret-key-alpha', 'secret-key-beta'],
          batchBoundaries: [2, 4],
        }),
      ),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'batch-key-locality-lost',
          loopIdentity: 'loop/orders',
          siteIdentity: 'read/customer',
          loopName: 'hydrateOrders',
          queryIdentity: 'customer-by-id',
          before: {
            file: 'src/orders.ts',
            line: 12,
            batchCount: 2,
            observationCount: 4,
            globalDistinctKeys: 2,
            distinctKeysPerBatch: [1, 1],
            batchLocalReads: 2,
            additionalReads: 0,
          },
          after: {
            file: 'src/orders-refactored.ts',
            line: 44,
            batchCount: 2,
            observationCount: 4,
            globalDistinctKeys: 2,
            distinctKeysPerBatch: [2, 2],
            batchLocalReads: 4,
            additionalReads: 2,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-key-alpha');
    expect(serialized).not.toContain('secret-key-beta');
  });

  it('deduplicates duplicate keys within one batch', () => {
    const result = compare(
      snapshot(
        site({
          keys: ['k1', 'k1', 'k2', 'k2'],
          batchBoundaries: [4],
        }),
      ),
      snapshot(
        site({
          keys: ['k1', 'k2', 'k1', 'k2'],
          batchBoundaries: [4],
        }),
      ),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('handles a short tail batch accurately', () => {
    const result = compare(
      snapshot(
        site({
          keys: ['k1', 'k1', 'k1', 'k2', 'k3'],
          batchBoundaries: [2, 4, 5],
        }),
      ),
      snapshot(
        site({
          keys: ['k1', 'k2', 'k1', 'k3', 'k1'],
          batchBoundaries: [2, 4, 5],
        }),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'batch-key-locality-lost',
      before: {
        batchCount: 3,
        observationCount: 5,
        globalDistinctKeys: 3,
        distinctKeysPerBatch: [1, 2, 1],
        batchLocalReads: 4,
        additionalReads: 1,
      },
      after: {
        batchCount: 3,
        observationCount: 5,
        globalDistinctKeys: 3,
        distinctKeysPerBatch: [2, 2, 1],
        batchLocalReads: 5,
        additionalReads: 2,
      },
    });
  });

  it('ignores equivalent permutations within batches and across reordered batches', () => {
    const result = compare(
      snapshot(
        site({
          keys: ['k1', 'k2', 'k2', 'k3', 'k1'],
          batchBoundaries: [2, 4, 5],
        }),
      ),
      snapshot(
        site({
          keys: ['k1', 'k3', 'k2', 'k2', 'k1'],
          batchBoundaries: [1, 3, 5],
        }),
      ),
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('emits no diagnostic when grouping improves locality', () => {
    const result = compare(
      snapshot(
        site({
          keys: ['k1', 'k2', 'k1', 'k2'],
          batchBoundaries: [2, 4],
        }),
      ),
      snapshot(
        site({
          keys: ['k1', 'k1', 'k2', 'k2'],
          batchBoundaries: [2, 4],
        }),
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive when the key population changes', () => {
    const differentCounts = compare(
      snapshot(site({ keys: ['k1', 'k1', 'k2', 'k2'], batchBoundaries: [2, 4] })),
      snapshot(site({ keys: ['k1', 'k2', 'k2', 'k2'], batchBoundaries: [2, 4] })),
    );
    expect(differentCounts).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const differentKeys = compare(
      snapshot(site({ keys: ['k1', 'k1', 'k2', 'k2'], batchBoundaries: [2, 4] })),
      snapshot(site({ keys: ['k1', 'k3', 'k1', 'k3'], batchBoundaries: [2, 4] })),
    );
    expect(differentKeys).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const differentLength = compare(
      snapshot(site({ keys: ['k1', 'k2'], batchBoundaries: [2] })),
      snapshot(site({ keys: ['k1', 'k2', 'k1'], batchBoundaries: [2, 3] })),
    );
    expect(differentLength).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('returns inconclusive for incomplete snapshots or missing evidence', () => {
    expect(compare({ complete: false, sites: [site()] }, snapshot(site()))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(compare(snapshot(site()), snapshot(site({ keys: null })))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(compare(snapshot(site()), snapshot(site({ batchBoundaries: null })))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(compare(snapshot(site()), snapshot(site({ reuseScope: 'unknown' })))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('does not mix partial diagnostics with an inconclusive comparison', () => {
    const regressedBefore = site({
      loopIdentity: 'loop/a',
      siteIdentity: 'read/1',
      keys: ['k1', 'k1', 'k2', 'k2'],
      batchBoundaries: [2, 4],
    });
    const regressedAfter = site({
      loopIdentity: 'loop/a',
      siteIdentity: 'read/1',
      keys: ['k1', 'k2', 'k1', 'k2'],
      batchBoundaries: [2, 4],
    });
    const unknownBefore = site({ loopIdentity: 'loop/b', siteIdentity: 'read/2' });
    const unknownAfter = site({
      loopIdentity: 'loop/b',
      siteIdentity: 'read/2',
      batchBoundaries: null,
    });

    expect(
      compare(snapshot(regressedBefore, unknownBefore), snapshot(regressedAfter, unknownAfter)),
    ).toEqual({
      validatorVersion: LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('suppresses non-batch-local reuse scopes and changed queries', () => {
    const regrouped = {
      keys: ['secret-key-alpha', 'secret-key-beta', 'secret-key-alpha', 'secret-key-beta'],
      batchBoundaries: [2, 4],
    };
    expect(
      compare(
        snapshot(site({ reuseScope: 'global' })),
        snapshot(site({ reuseScope: 'global', ...regrouped })),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        snapshot(site({ reuseScope: 'none' })),
        snapshot(site({ reuseScope: 'none', ...regrouped })),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(snapshot(site()), snapshot(site({ queryIdentity: 'other-query', ...regrouped })))
        .diagnostics,
    ).toEqual([]);
  });

  it('accepts empty key observations with empty batch boundaries', () => {
    expect(
      compare(
        snapshot(site({ keys: [], batchBoundaries: [] })),
        snapshot(site({ keys: [], batchBoundaries: [] })),
      ),
    ).toEqual({
      validatorVersion: LOOP_QUERY_BATCH_KEY_LOCALITY_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('rejects invalid boundaries, duplicates, contradictory names and oversized inputs without echoing keys', () => {
    expect(() => compare(snapshot(site({ batchBoundaries: [2, 2, 4] })), snapshot(site()))).toThrow(
      'invalid loop query batch boundary',
    );
    expect(() => compare(snapshot(site({ batchBoundaries: [2, 3] })), snapshot(site()))).toThrow(
      'loop query batch boundaries must cover all key observations',
    );
    expect(() =>
      compare(snapshot(site({ keys: [], batchBoundaries: [1] })), snapshot(site())),
    ).toThrow('invalid loop query batch boundaries for empty keys');
    expect(() => compare(snapshot(site({ keys: ['raw\nsecret'] })), snapshot(site()))).toThrow(
      'invalid loop query key observation',
    );

    const duplicate = site();
    expect(() => compare(snapshot(duplicate), snapshot(duplicate, duplicate))).toThrow(
      'duplicate loop query batch key locality site',
    );
    expect(() =>
      compare(
        snapshot(
          site({ siteIdentity: 'read/1', loopName: 'one' }),
          site({ siteIdentity: 'read/2', loopName: 'two' }),
        ),
        snapshot(),
      ),
    ).toThrow('contradictory loop query batch key locality loop identity');

    const tooManyKeys = Array.from({ length: 10_001 }, (_, index) => `k${index}`);
    expect(() =>
      compare(
        snapshot(site({ keys: tooManyKeys, batchBoundaries: [10_001] })),
        snapshot(site({ keys: tooManyKeys, batchBoundaries: [10_001] })),
      ),
    ).toThrow('invalid or oversized loop query key observations');
  });
});
