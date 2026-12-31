import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryPayloadBatches,
  LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
} from '../src/loop-query-payload-batches.js';

interface SiteOptions {
  functionIdentity?: string;
  siteIdentity?: string;
  functionName?: string;
  file?: string;
  line?: number;
  multiplicity?: 'unknown' | 'single' | 'repeated';
  maxItems?: number | null;
  maxPayloadBytes?: number | null;
  requestOverheadBytes?: number | null;
}

const site = (options: SiteOptions = {}) => ({
  functionIdentity: options.functionIdentity ?? 'fn-1',
  siteIdentity: options.siteIdentity ?? 'query-1',
  functionName: options.functionName ?? 'loadItems',
  file: options.file ?? 'src/items.ts',
  line: options.line ?? 12,
  multiplicity: options.multiplicity ?? 'repeated',
  maxItems: options.maxItems === undefined ? 10 : options.maxItems,
  maxPayloadBytes: options.maxPayloadBytes === undefined ? 100 : options.maxPayloadBytes,
  requestOverheadBytes:
    options.requestOverheadBytes === undefined ? 0 : options.requestOverheadBytes,
});

const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });

const compare = (
  before: unknown,
  after: unknown,
  itemSizesBytes: readonly number[] | null = [30, 30, 30],
) =>
  compareLoopQueryPayloadBatches({
    before: before as never,
    after: after as never,
    itemSizesBytes,
  });

describe('loop query payload batches', () => {
  it('handles exact fits without extra requests', () => {
    const result = compare(
      snapshot(site({ maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 10 })),
      snapshot(site({ line: 20, maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 10 })),
      [30, 30, 30],
    );
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports an additional request on a one-byte overflow', () => {
    const result = compare(
      snapshot(site({ line: 12, maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 10 })),
      snapshot(site({ line: 24, maxItems: 10, maxPayloadBytes: 99, requestOverheadBytes: 10 })),
      [30, 30, 30],
    );
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'payload-batch-requests-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          before: {
            file: 'src/items.ts',
            line: 12,
            maxItems: 10,
            maxPayloadBytes: 100,
            requestOverheadBytes: 10,
            requests: 1,
          },
          after: {
            file: 'src/items.ts',
            line: 24,
            maxItems: 10,
            maxPayloadBytes: 99,
            requestOverheadBytes: 10,
            requests: 2,
          },
          additionalRequests: 1,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('uses ordered greedy packing without reordering items', () => {
    // Reordered into [60, 30] + [60, 30], cap 100 would need 2 requests.
    // Ordered greedy packing gives [60], [60, 30], [30] => 3 requests.
    const result = compare(
      snapshot(site({ maxItems: 10, maxPayloadBytes: 120, requestOverheadBytes: 0 })),
      snapshot(site({ maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 0 })),
      [60, 60, 30, 30],
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'payload-batch-requests-increased',
          before: { requests: 2 },
          after: { requests: 3 },
          additionalRequests: 1,
        },
      ],
    });
  });

  it('respects competing item count limits alongside byte caps', () => {
    // Bytes fit easily (10+10+10+10=40 <= 100), so maxItems drives splitting: 4/4=1 -> ceil(4/2)=2
    const result = compare(
      snapshot(site({ maxItems: 4, maxPayloadBytes: 100, requestOverheadBytes: 0 })),
      snapshot(site({ maxItems: 2, maxPayloadBytes: 100, requestOverheadBytes: 0 })),
      [10, 10, 10, 10],
    );
    expect(result).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'payload-batch-requests-increased',
          before: { maxItems: 4, requests: 1 },
          after: { maxItems: 2, requests: 2 },
          additionalRequests: 1,
        },
      ],
    });

    // When byte cap already requires 3 requests, shrinking maxItems from 4 to 2 adds no requests.
    const unchanged = compare(
      snapshot(site({ maxItems: 4, maxPayloadBytes: 50, requestOverheadBytes: 0 })),
      snapshot(site({ maxItems: 2, maxPayloadBytes: 50, requestOverheadBytes: 0 })),
      [30, 30, 30],
    );
    expect(unchanged.status).toBe('complete');
    expect(unchanged.diagnostics).toEqual([]);
  });

  it('reports additional requests when per-request overhead increases', () => {
    const result = compare(
      snapshot(site({ maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 10 })),
      snapshot(site({ maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 25 })),
      [40, 40],
    );
    // before: 10 + 40 + 40 = 90 <= 100 (1 request)
    // after: 25 + 40 = 65, + 40 = 105 > 100 -> 2 requests
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'payload-batch-requests-increased',
          before: { requestOverheadBytes: 10, requests: 1 },
          after: { requestOverheadBytes: 25, requests: 2 },
          additionalRequests: 1,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('keeps stable totals separate across different functions with matching site names', () => {
    const result = compare(
      snapshot(site({ functionIdentity: 'fn-a', siteIdentity: 'query', maxPayloadBytes: 100 })),
      snapshot(site({ functionIdentity: 'fn-b', siteIdentity: 'query', maxPayloadBytes: 40 })),
      [30, 30, 30],
    );
    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('distinguishes an item that cannot fit in an empty request from unknown sizes and zero work', () => {
    const tooLargeItem = compare(
      snapshot(site({ maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 10 })),
      snapshot(site({ line: 30, maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 20 })),
      [20, 81],
    );
    expect(tooLargeItem).toEqual({
      validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'item-exceeds-empty-request',
          functionIdentity: 'fn-1',
          siteIdentity: 'query-1',
          functionName: 'loadItems',
          revision: 'after',
          file: 'src/items.ts',
          line: 30,
          itemIndex: 1,
          itemBytes: 81,
          requestOverheadBytes: 20,
          maxPayloadBytes: 100,
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const overheadExceedsCap = compare(
      snapshot(site({ maxItems: 10, maxPayloadBytes: 50, requestOverheadBytes: 60 })),
      snapshot(site({ maxItems: 10, maxPayloadBytes: 100, requestOverheadBytes: 10 })),
      [10],
    );
    expect(overheadExceedsCap).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'item-exceeds-empty-request',
          revision: 'before',
          itemIndex: 0,
          itemBytes: 10,
          requestOverheadBytes: 60,
          maxPayloadBytes: 50,
          evidenceLevel: 'model_inferred',
        },
      ],
    });

    const zeroWork = compare(
      snapshot(site({ maxItems: 10, maxPayloadBytes: 50, requestOverheadBytes: 60 })),
      snapshot(site({ maxItems: 1, maxPayloadBytes: 1, requestOverheadBytes: 1 })),
      [],
    );
    expect(zeroWork).toEqual({
      validatorVersion: LOOP_QUERY_PAYLOAD_BATCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('marks unknown sizes, incomplete snapshots, and unknown limits inconclusive', () => {
    const unknownSizes = compare(snapshot(site()), snapshot(site()), null);
    expect(unknownSizes).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });

    const incomplete = compare({ complete: false, sites: [site()] }, snapshot(site()), [10]);
    expect(incomplete).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });

    for (const override of [
      { maxItems: null },
      { maxPayloadBytes: null },
      { requestOverheadBytes: null },
    ]) {
      const result = compare(snapshot(site(override)), snapshot(site()), [10]);
      expect(result).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('checks safe arithmetic without overflowing near MAX_SAFE_INTEGER', () => {
    const halfMax = Math.floor(Number.MAX_SAFE_INTEGER / 2);
    const exactSafe = compare(
      snapshot(
        site({
          maxItems: 10,
          maxPayloadBytes: Number.MAX_SAFE_INTEGER,
          requestOverheadBytes: halfMax,
        }),
      ),
      snapshot(
        site({
          maxItems: 10,
          maxPayloadBytes: Number.MAX_SAFE_INTEGER,
          requestOverheadBytes: halfMax + 2,
        }),
      ),
      [halfMax],
    );
    expect(exactSafe).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'item-exceeds-empty-request',
          revision: 'after',
          itemIndex: 0,
          itemBytes: halfMax,
        },
      ],
    });

    expect(() =>
      compare(snapshot(site()), snapshot(site()), [Number.MAX_SAFE_INTEGER, 1]),
    ).toThrow();
    expect(() =>
      compare(snapshot(site()), snapshot(site()), [Number.MAX_SAFE_INTEGER + 1]),
    ).toThrow();
    expect(() => compare(snapshot(site()), snapshot(site()), [-1])).toThrow();
    expect(() =>
      compare(snapshot(site({ maxPayloadBytes: Number.MAX_SAFE_INTEGER + 1 })), snapshot(site())),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site({ requestOverheadBytes: Number.MAX_SAFE_INTEGER + 1 })),
        snapshot(site()),
      ),
    ).toThrow();
    expect(() =>
      compare(snapshot(site({ maxItems: Number.MAX_SAFE_INTEGER + 1 })), snapshot(site())),
    ).toThrow();
  });

  it('bounds total input size and rejects invalid sites', () => {
    const oversizedItems = new Array<number>(100_001).fill(0);
    expect(() => compare(snapshot(site()), snapshot(site()), oversizedItems)).toThrow();

    expect(() => compare(snapshot(site({ maxItems: 0 })), snapshot(site()), [10])).toThrow();
    expect(() => compare(snapshot(site({ maxPayloadBytes: 0 })), snapshot(site()), [10])).toThrow();
    expect(() =>
      compare(snapshot(site({ requestOverheadBytes: -1 })), snapshot(site()), [10]),
    ).toThrow();
    expect(() =>
      compare(
        snapshot(site({ file: '../escape.ts' })),
        snapshot(site({ file: '../escape.ts' })),
        [10],
      ),
    ).toThrow();
    expect(() => compare(snapshot(site(), site()), snapshot(site()), [10])).toThrow();
    expect(() =>
      compare(
        snapshot(
          site({ siteIdentity: 'q-1', functionName: 'loadA' }),
          site({ siteIdentity: 'q-2', functionName: 'loadB' }),
        ),
        snapshot(site()),
        [10],
      ),
    ).toThrow();
  });
});
