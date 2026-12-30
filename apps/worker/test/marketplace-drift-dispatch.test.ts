import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { dispatchMarketplaceDrift } from '../src/marketplace-drift-dispatch.js';
import type { Reader, Subscription } from '../src/marketplace-drift-report.js';

const base: Subscription = {
  subscriptionId: 'sub-1',
  tenantId: 'tenant-1',
  billingAccountId: 'account-1',
  plan: 'pro',
  status: 'active',
  scheduled: null,
};
const reader =
  (items: Subscription[]): Reader =>
  async () => ({ items, nextCursor: null });
const effectId = (proposalId: string, kind: 'quarantine' | 'alert') =>
  createHash('sha256')
    .update(JSON.stringify(['marketplace-drift-effect-v1', proposalId, kind]))
    .digest('hex');
function fixture(overrides: Partial<Parameters<typeof dispatchMarketplaceDrift>[0]> = {}) {
  const quarantines = new Map<string, unknown>();
  const alerts = new Map<string, unknown>();
  const quarantine = vi.fn(async (id: string, proposal: unknown) => {
    if (!quarantines.has(id)) quarantines.set(id, proposal);
  });
  const alert = vi.fn(async (id: string, proposal: unknown) => {
    if (!alerts.has(id)) alerts.set(id, proposal);
  });
  const options = {
    runId: 'tick-1',
    marketplace: reader([{ ...base, plan: 'basic' }]),
    local: reader([base]),
    quarantine,
    alert,
    ...overrides,
  };
  return { options, quarantines, alerts, quarantine, alert };
}

describe('Marketplace drift dispatch', () => {
  it('leaves matching inventories alone and quarantines a missing local record', async () => {
    const matched = fixture({
      marketplace: reader([base]),
      local: reader([base]),
    });
    expect(await dispatchMarketplaceDrift(matched.options)).toEqual({
      kind: 'complete',
      matched: 1,
      proposals: 0,
    });
    expect(matched.quarantine).not.toHaveBeenCalled();
    expect(matched.alert).not.toHaveBeenCalled();

    const missing = fixture({ marketplace: reader([base]), local: reader([]) });
    expect(await dispatchMarketplaceDrift(missing.options)).toEqual({
      kind: 'complete',
      matched: 0,
      proposals: 1,
    });
    expect(missing.quarantine.mock.calls[0]?.[1]).toMatchObject({ reason: 'missing_local' });
    expect(missing.alert).toHaveBeenCalledTimes(1);
  });

  it('dispatches only a complete report and applies the proposal quarantine and alert', async () => {
    const f = fixture();
    const result = await dispatchMarketplaceDrift(f.options);
    expect(result.kind).toBe('complete');
    expect(f.quarantine).toHaveBeenCalledTimes(1);
    expect(f.alert).toHaveBeenCalledTimes(1);
    const proposal = f.quarantine.mock.calls[0]?.[1];
    expect(f.quarantine.mock.calls[0]?.[0]).toBe(
      effectId((proposal as { id: string }).id, 'quarantine'),
    );
    expect(f.alert.mock.calls[0]?.[0]).toBe(effectId((proposal as { id: string }).id, 'alert'));
  });

  it('skips quarantine when the report proposal forbids it but still alerts ambiguity', async () => {
    const f = fixture({ local: reader([base, { ...base, tenantId: 'tenant-2' }]) });
    const result = await dispatchMarketplaceDrift(f.options);
    expect(result.kind).toBe('complete');
    expect(f.quarantine).not.toHaveBeenCalled();
    expect(f.alert).toHaveBeenCalledTimes(1);
    expect(f.alert.mock.calls[0]?.[1]).toMatchObject({
      reason: 'ambiguous',
      scope: { subscriptionId: 'sub-1' },
    });
    expect((f.alert.mock.calls[0]?.[1] as { scope: object }).scope).not.toHaveProperty('tenantId');
  });

  it('does not apply effects when either inventory is incomplete', async () => {
    const f = fixture({
      marketplace: async (cursor) => {
        if (cursor) throw new Error('later page failed');
        return { items: [{ ...base, plan: 'basic' }], nextCursor: 'page-2' };
      },
    });
    expect(await dispatchMarketplaceDrift(f.options)).toEqual({
      kind: 'unavailable',
      source: 'marketplace',
    });
    expect(f.quarantine).not.toHaveBeenCalled();
    expect(f.alert).not.toHaveBeenCalled();
  });

  it('reports a conflicting schedule as drift and applies its effects', async () => {
    const f = fixture({
      marketplace: reader([{ ...base, scheduled: { kind: 'cancel', effectiveAt: 1000 } }]),
    });
    const result = await dispatchMarketplaceDrift(f.options);
    expect(result.kind).toBe('complete');
    expect(f.quarantine.mock.calls[0]?.[1]).toMatchObject({
      reason: 'mismatched',
      differences: ['scheduled'],
    });
  });

  it('returns stable effect identities for a stable tick and permits sink deduplication on retry', async () => {
    let failAlert = true;
    const f = fixture({
      alert: async (id, proposal) => {
        if (failAlert) {
          failAlert = false;
          throw new Error('alert offline');
        }
        await f.alert(id, proposal);
      },
    });
    const first = await dispatchMarketplaceDrift(f.options);
    expect(first.kind).toBe('partial_failure');
    if (first.kind !== 'partial_failure') throw new Error('expected partial failure');
    expect(f.quarantines.size).toBe(1);
    const proposalId = (f.quarantine.mock.calls[0]?.[1] as { id: string }).id;
    expect(first.failed).toEqual([{ kind: 'alert', effectId: effectId(proposalId, 'alert') }]);
    const second = await dispatchMarketplaceDrift(f.options);
    expect(second.kind).toBe('complete');
    expect(f.quarantines.size).toBe(1);
    expect(f.alerts.size).toBe(1);
    expect(f.alert.mock.calls[0]?.[0]).toBe(effectId(proposalId, 'alert'));
  });

  it('does not overlap simultaneous ticks', async () => {
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const f = fixture({
      quarantine: async () => {
        entered();
        await blocked;
      },
    });
    const first = dispatchMarketplaceDrift(f.options);
    await started;
    const second = await dispatchMarketplaceDrift({ ...f.options, runId: 'tick-2' });
    release();
    expect(second).toEqual({ kind: 'busy' });
    expect((await first).kind).toBe('complete');
  });
});
