import { describe, expect, it } from 'vitest';
import {
  marketplaceDriftReport,
  type Subscription,
  type Reader,
} from '../src/marketplace-drift-report.js';

const base: Subscription = {
  subscriptionId: 's1',
  tenantId: 't1',
  billingAccountId: 'b1',
  plan: 'pro',
  status: 'active',
  scheduled: null,
};
const reader =
  (items: Subscription[]): Reader =>
  async () => ({ items, nextCursor: null });
const run = (marketplace: Reader, local: Reader, runId = 'run-1') =>
  marketplaceDriftReport({ runId, marketplace, local });

describe('Marketplace drift report', () => {
  it('reports clean agreement across complete pages', async () => {
    const result = await run(
      async (cursor) =>
        cursor === null ? { items: [], nextCursor: 'next' } : { items: [base], nextCursor: null },
      reader([base]),
    );
    expect(result).toEqual({ kind: 'complete', matched: 1, proposals: [] });
  });
  it('compares scheduled downgrade without changing the current plan', async () => {
    const scheduled = { kind: 'plan' as const, plan: 'basic', effectiveAt: 1000 };
    const result = await run(reader([{ ...base, scheduled }]), reader([base]));
    expect(result.kind).toBe('complete');
    if (result.kind === 'complete')
      expect(result.proposals[0]).toMatchObject({
        reason: 'mismatched',
        differences: ['scheduled'],
        scope: { tenantId: 't1', billingAccountId: 'b1', subscriptionId: 's1' },
      });
  });
  it('detects cancellation status and scheduled cancellation drift', async () => {
    const result = await run(
      reader([{ ...base, status: 'cancelled', scheduled: { kind: 'cancel', effectiveAt: 1000 } }]),
      reader([base]),
    );
    if (result.kind !== 'complete') throw new Error('unavailable');
    expect(result.proposals[0]?.differences).toEqual(['status', 'scheduled']);
  });
  it('finds missing and unexpected subscriptions and plan mismatch', async () => {
    const result = await run(
      reader([base, { ...base, subscriptionId: 's2' }]),
      reader([
        { ...base, plan: 'basic' },
        { ...base, subscriptionId: 's3' },
      ]),
    );
    if (result.kind !== 'complete') throw new Error('unavailable');
    expect(result.proposals.map((p) => [p.scope.subscriptionId, p.reason, p.differences])).toEqual([
      ['s1', 'mismatched', ['plan']],
      ['s2', 'missing_local', []],
      ['s3', 'unexpected_local', []],
    ]);
  });
  it('does not attribute or quarantine duplicate claims, even identical ones', async () => {
    const result = await run(reader([base]), reader([base, { ...base, tenantId: 't2' }]));
    if (result.kind !== 'complete') throw new Error('unavailable');
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]).toMatchObject({
      reason: 'ambiguous',
      scope: { subscriptionId: 's1' },
      quarantine: false,
      alert: true,
    });
    expect(result.proposals[0]?.scope).not.toHaveProperty('tenantId');
  });
  it('returns unavailable without proposals when pagination fails or loops', async () => {
    const failed: Reader = async (cursor) => {
      if (cursor) throw new Error('failure');
      return { items: [base], nextCursor: 'next' };
    };
    expect(await run(failed, reader([]))).toEqual({ kind: 'unavailable', source: 'marketplace' });
    expect(await run(reader([]), async () => ({ items: [base], nextCursor: 'loop' }))).toEqual({
      kind: 'unavailable',
      source: 'local',
    });
  });
  it('returns deterministic proposals and identities regardless of page order', async () => {
    const other = { ...base, subscriptionId: 's2' };
    const a = await run(reader([base, other]), reader([]));
    const b = await run(reader([other, base]), reader([]));
    expect(a).toEqual(b);
    if (a.kind !== 'complete') throw new Error('unavailable');
    expect(a.proposals[0]).toMatchObject({ quarantine: true, alert: true });
    expect(a.proposals[0]?.id).not.toBe(a.proposals[1]?.id);
    expect(await run(reader([base, other]), reader([]), 'run-2')).not.toEqual(a);
  });
  it('rejects incomplete or malformed normalized data as unavailable', async () => {
    expect(await run(reader([{ ...base, plan: '' }]), reader([]))).toEqual({
      kind: 'unavailable',
      source: 'marketplace',
    });
    expect(
      await run(async () => ({ items: [base], nextCursor: undefined }) as never, reader([])),
    ).toEqual({ kind: 'unavailable', source: 'marketplace' });
  });
  it('rejects sparse pages from either reader as unavailable', async () => {
    const sparse = reader(new Array<Subscription>(1));
    expect(await run(sparse, reader([]))).toEqual({ kind: 'unavailable', source: 'marketplace' });
    expect(await run(reader([]), sparse)).toEqual({ kind: 'unavailable', source: 'local' });
  });
  it('compares large single pages the same as smaller pages on either side', async () => {
    const items = Array.from({ length: 150_000 }, (_, i) => ({
      ...base,
      subscriptionId: `s${i}`,
    }));
    const paged: Reader = async (cursor) => {
      const offset = cursor === null ? 0 : Number(cursor);
      const next = offset + 10_000;
      return {
        items: items.slice(offset, next),
        nextCursor: next < items.length ? `${next}` : null,
      };
    };
    const expected = { kind: 'complete', matched: items.length, proposals: [] };
    expect(await run(paged, paged)).toEqual(expected);
    expect(await run(reader(items), paged)).toEqual(expected);
    expect(await run(paged, reader(items))).toEqual(expected);
  }, 30_000);
  it('handles large duplicate pages from either reader as ambiguous', async () => {
    const duplicates = Array.from({ length: 150_000 }, () => base);
    const expected = {
      kind: 'complete',
      matched: 0,
      proposals: [
        expect.objectContaining({
          reason: 'ambiguous',
          scope: { subscriptionId: 's1' },
          differences: [],
          quarantine: false,
          alert: true,
        }),
      ],
    };
    expect(await run(reader(duplicates), reader([base]))).toEqual(expected);
    expect(await run(reader([base]), reader(duplicates))).toEqual(expected);
  }, 30_000);
});
