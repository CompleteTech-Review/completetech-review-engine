import { describe, expect, it } from 'vitest';
import { compareLoopReadDeduplication } from '../src/loop-read-deduplication.js';

const site = (
  loopIdentity: string,
  siteIdentity: string,
  loopName: string,
  line: number,
  overrides: Partial<{
    keyIdentity: string;
    queryIdentity: string;
    repetition: 'unknown' | 'single' | 'repeated';
    deduplication: 'unknown' | 'deduplicated' | 'not-deduplicated';
  }> = {},
) => ({
  loopIdentity,
  siteIdentity,
  loopName,
  file: 'src/orders.ts',
  line,
  keyIdentity: 'order-id',
  queryIdentity: 'load-order',
  repetition: 'repeated' as const,
  deduplication: 'deduplicated' as const,
  ...overrides,
});
const snapshot = (...sites: ReturnType<typeof site>[]) => ({ complete: true, sites });
const compare = (before: unknown, after: unknown) =>
  compareLoopReadDeduplication({ before: before as never, after: after as never });

describe('loop read deduplication', () => {
  it('detects a recorded repeated key after the documented deduplication step is lost', () => {
    const result = compare(
      snapshot(site('outer/orders', 'read/order', 'orders', 10)),
      snapshot(
        site('outer/orders', 'read/order', 'orders', 15, {
          deduplication: 'not-deduplicated',
        }),
      ),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'deduplication-lost',
          loopIdentity: 'outer/orders',
          siteIdentity: 'read/order',
          before: { line: 10, keyIdentity: 'order-id', deduplication: 'deduplicated' },
          after: {
            line: 15,
            keyIdentity: 'order-id',
            repetition: 'repeated',
            deduplication: 'not-deduplicated',
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not pair different key identities or changed query identities', () => {
    const result = compare(
      snapshot(site('loop', 'read/a', 'orders', 10), site('loop', 'read/b', 'orders', 11)),
      snapshot(
        site('loop', 'read/a', 'orders', 10, {
          keyIdentity: 'customer-id',
          deduplication: 'not-deduplicated',
        }),
        site('loop', 'read/b', 'orders', 11, {
          queryIdentity: 'load-customer',
          deduplication: 'not-deduplicated',
        }),
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('retains moved source locations by stable loop and site identity', () => {
    const result = compare(
      snapshot(site('loop', 'read', 'orders', 10)),
      snapshot(site('loop', 'read', 'orders', 42, { deduplication: 'not-deduplicated' })),
    );
    expect(result.diagnostics[0]).toMatchObject({
      before: { file: 'src/orders.ts', line: 10 },
      after: { file: 'src/orders.ts', line: 42 },
    });
  });

  it('keeps nested loops separate and reports only the matching inner loop', () => {
    const result = compare(
      snapshot(site('outer', 'read', 'orders', 10), site('outer/inner', 'read', 'items', 11)),
      snapshot(
        site('outer', 'read', 'orders', 10, { deduplication: 'not-deduplicated' }),
        site('outer/inner', 'read', 'items', 12, { deduplication: 'not-deduplicated' }),
      ),
    );
    expect(
      result.diagnostics.map((item) =>
        item.code === 'inconclusive' ? item.code : item.loopIdentity,
      ),
    ).toEqual(['outer', 'outer/inner']);
  });

  it('does not turn unknown repetition or deduplication evidence into explicit loss', () => {
    const result = compare(
      snapshot(
        site('loop', 'unknown-repetition', 'orders', 10, { repetition: 'unknown' }),
        site('loop', 'unknown-dedup', 'orders', 11, { deduplication: 'unknown' }),
      ),
      snapshot(
        site('loop', 'unknown-repetition', 'orders', 10, {
          repetition: 'unknown',
          deduplication: 'not-deduplicated',
        }),
        site('loop', 'unknown-dedup', 'orders', 11, { deduplication: 'not-deduplicated' }),
      ),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects duplicate sites and marks incomplete inventories inconclusive', () => {
    const duplicate = site('loop', 'read', 'orders', 10);
    expect(() => compare(snapshot(duplicate), snapshot(duplicate, duplicate))).toThrow();
    const result = compare(snapshot(duplicate), { complete: false, sites: [duplicate] });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      evidenceLevel: 'model_inferred',
    });
  });
});
