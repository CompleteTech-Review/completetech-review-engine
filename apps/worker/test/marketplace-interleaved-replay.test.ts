import { describe, expect, it } from 'vitest';
import {
  marketplaceDriftReport,
  type Reader,
  type Subscription,
} from '../src/marketplace-drift-report.js';
import {
  projectMarketplaceEntitlementChange,
  type MarketplaceObservation,
} from '../src/marketplace-entitlement-change.js';

interface State {
  readonly current: { readonly plan: string; readonly effectiveFrom: number } | null;
  readonly pending: {
    readonly changeId: string;
    readonly effectiveAt: number;
    readonly plan: string;
  } | null;
  readonly status: Subscription['status'] | null;
  readonly deliveries: readonly string[];
}

const initial = (): State => ({ current: null, pending: null, status: null, deliveries: [] });

function apply(state: State, subscriptionId: string, observation: MarketplaceObservation): State {
  const projection = projectMarketplaceEntitlementChange({
    observation,
    subscriptionId,
    appliedDeliveryIds: state.deliveries,
    planMappings: { marketplace_pro: 'pro', marketplace_starter: 'starter' },
    current: state.current,
    pending: state.pending,
  });
  if (projection.kind === 'replay') return state;

  let current = state.current;
  let pending = state.pending;
  let status = state.status;
  switch (projection.operation.kind) {
    case 'set':
      current = {
        plan: projection.operation.plan,
        effectiveFrom: projection.operation.effectiveAt,
      };
      pending = null;
      status = 'active';
      break;
    case 'schedule':
      current = projection.operation.current;
      pending = {
        changeId: projection.operation.changeId,
        effectiveAt: projection.operation.effectiveAt,
        plan: projection.operation.plan,
      };
      break;
    case 'cancel_schedule':
      pending = null;
      break;
    case 'end':
      pending = null;
      status = 'cancelled';
      break;
  }
  return { current, pending, status, deliveries: [...state.deliveries, projection.deliveryId] };
}

const scope = (subscriptionId: string, tenantId: string, billingAccountId: string) => ({
  subscriptionId,
  tenantId,
  billingAccountId,
});

function snapshot(state: State, owner: ReturnType<typeof scope>): Subscription | null {
  if (!state.current || !state.status) return null;
  return {
    ...owner,
    plan: state.current.plan,
    status: state.status,
    scheduled:
      state.pending === null
        ? null
        : { kind: 'plan', plan: state.pending.plan, effectiveAt: state.pending.effectiveAt },
  };
}

function reader(rows: readonly Subscription[], pageSize: number): Reader {
  return async (cursor) => {
    const offset = cursor === null ? 0 : Number(cursor);
    const items = rows.slice(offset, offset + pageSize);
    const next = offset + pageSize;
    return { items, nextCursor: next < rows.length ? String(next) : null };
  };
}

describe('Marketplace interleaved subscription replay', () => {
  it('keeps same-named plans and pending state isolated across interleaved batches and replay', async () => {
    const a = scope('subscription-a', 'tenant-a', 'billing-a');
    const b = scope('subscription-b', 'tenant-b', 'billing-b');
    const decoy: Subscription = {
      ...scope('subscription-decoy', 'tenant-decoy', 'billing-decoy'),
      plan: 'pro',
      status: 'active',
      scheduled: null,
    };
    const states = new Map([
      [a.subscriptionId, initial()],
      [b.subscriptionId, initial()],
    ]);
    const remote = new Map<string, Subscription>();
    const actions: { readonly owner: typeof a; readonly observation: MarketplaceObservation }[] = [
      {
        owner: a,
        observation: {
          action: 'purchased',
          deliveryId: 'a-1',
          subscriptionId: a.subscriptionId,
          effectiveAt: 100,
          planId: 'marketplace_pro',
        },
      },
      {
        owner: b,
        observation: {
          action: 'purchased',
          deliveryId: 'b-1',
          subscriptionId: b.subscriptionId,
          effectiveAt: 110,
          planId: 'marketplace_pro',
        },
      },
      {
        owner: a,
        observation: {
          action: 'pending_change',
          deliveryId: 'a-2',
          subscriptionId: a.subscriptionId,
          effectiveAt: 300,
          planId: 'marketplace_starter',
          changeId: 'a-change',
        },
      },
      {
        owner: b,
        observation: {
          action: 'pending_change',
          deliveryId: 'b-2',
          subscriptionId: b.subscriptionId,
          effectiveAt: 310,
          planId: 'marketplace_starter',
          changeId: 'b-change',
        },
      },
      {
        owner: a,
        observation: {
          action: 'pending_change_cancelled',
          deliveryId: 'a-3',
          subscriptionId: a.subscriptionId,
          changeId: 'a-change',
        },
      },
      {
        owner: b,
        observation: {
          action: 'changed',
          deliveryId: 'b-3',
          subscriptionId: b.subscriptionId,
          effectiveAt: 310,
          planId: 'marketplace_starter',
        },
      },
    ];

    for (const [index, action] of actions.entries()) {
      const updated = apply(
        states.get(action.owner.subscriptionId)!,
        action.owner.subscriptionId,
        action.observation,
      );
      states.set(action.owner.subscriptionId, updated);
      const projected = snapshot(updated, action.owner)!;
      remote.set(action.owner.subscriptionId, structuredClone(projected));

      // Every batch compares complete local and Marketplace inventories across multiple pages.
      const localRows = [
        snapshot(states.get(a.subscriptionId)!, a),
        snapshot(states.get(b.subscriptionId)!, b),
        decoy,
      ].filter((row): row is Subscription => row !== null);
      expect(
        await marketplaceDriftReport({
          runId: `interleaved-${index}`,
          marketplace: reader([decoy, ...remote.values()], 1 + (index % 2)),
          local: reader(localRows, 1 + ((index + 1) % 2)),
        }),
      ).toEqual({ kind: 'complete', matched: index === 0 ? 2 : 3, proposals: [] });
    }

    expect(states.get(a.subscriptionId)?.pending).toBeNull();
    expect(states.get(b.subscriptionId)?.pending).toBeNull();
    expect(states.get(a.subscriptionId)?.current?.plan).toBe('pro');
    expect(states.get(b.subscriptionId)?.current?.plan).toBe('starter');

    // A's earlier schedule delivery is a replay after its cancellation; neither subscription changes.
    const beforeReplay = structuredClone([...states]);
    const replayed = apply(
      states.get(a.subscriptionId)!,
      a.subscriptionId,
      actions[2]!.observation,
    );
    expect(replayed).toEqual(states.get(a.subscriptionId));
    expect([...states]).toEqual(beforeReplay);

    // The unrelated entitlement remains in agreement while B has an independent plan mismatch.
    const mismatchedB = { ...snapshot(states.get(b.subscriptionId)!, b)!, plan: 'pro' };
    const duplicateA = {
      ...snapshot(states.get(a.subscriptionId)!, a)!,
      tenantId: 'other-tenant',
      billingAccountId: 'other-billing',
    };
    for (const [index, pageSize] of [1, 2, 3].entries()) {
      const report = await marketplaceDriftReport({
        runId: `ownership-${index}`,
        marketplace: reader(
          [duplicateA, snapshot(states.get(a.subscriptionId)!, a)!, mismatchedB, decoy],
          pageSize,
        ),
        local: reader(
          [
            snapshot(states.get(a.subscriptionId)!, a)!,
            snapshot(states.get(b.subscriptionId)!, b)!,
            decoy,
          ],
          4 - pageSize,
        ),
      });
      expect(report.kind).toBe('complete');
      if (report.kind !== 'complete') throw new Error('Expected complete report');
      expect(report.proposals).toHaveLength(2);
      expect(report.proposals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reason: 'ambiguous',
            scope: { subscriptionId: a.subscriptionId },
            quarantine: false,
            alert: true,
          }),
          expect.objectContaining({
            reason: 'mismatched',
            scope: b,
            differences: ['plan'],
            quarantine: true,
            alert: true,
          }),
        ]),
      );
    }
  });
});
