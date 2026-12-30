import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  marketplaceDriftReport,
  type Reader,
  type Subscription,
} from '../src/marketplace-drift-report.js';
import {
  projectMarketplaceEntitlementChange,
  type MarketplaceObservation,
  type Projection,
} from '../src/marketplace-entitlement-change.js';

interface FixtureStep {
  readonly id: string;
  readonly expectedOperation: 'set' | 'schedule' | 'cancel_schedule' | 'end';
  readonly observation: MarketplaceObservation;
  readonly expectedRemote: Subscription;
}

interface MarketplaceActionsFixture {
  readonly synthetic: true;
  readonly notice: string;
  readonly scope: {
    readonly subscriptionId: string;
    readonly tenantId: string;
    readonly billingAccountId: string;
  };
  readonly decoySubscription: Subscription;
  readonly planMappings: Readonly<Record<string, string>>;
  readonly steps: readonly FixtureStep[];
  readonly mismatchedPendingChangeCancel: MarketplaceObservation;
}

interface LedgerState {
  readonly current: { readonly plan: string; readonly effectiveFrom: number } | null;
  readonly pending: {
    readonly changeId: string;
    readonly effectiveAt: number;
    readonly plan: string;
  } | null;
  readonly status: Subscription['status'] | null;
  readonly appliedDeliveryIds: readonly string[];
  readonly operationLog: readonly { readonly deliveryId: string; readonly kind: string }[];
}

const loadFixture = (): MarketplaceActionsFixture =>
  JSON.parse(
    readFileSync(new URL('./fixtures/marketplace-actions.json', import.meta.url), 'utf8'),
  ) as MarketplaceActionsFixture;

const emptyLedger = (): LedgerState => ({
  current: null,
  pending: null,
  status: null,
  appliedDeliveryIds: [],
  operationLog: [],
});

/** Test-only in-memory snapshot and delivery ledger applying pure projections. */
function applyObservation(
  state: LedgerState,
  subscriptionId: string,
  planMappings: Readonly<Record<string, string>>,
  observation: MarketplaceObservation,
): { readonly state: LedgerState; readonly projection: Projection } {
  const projection = projectMarketplaceEntitlementChange({
    observation,
    subscriptionId,
    appliedDeliveryIds: state.appliedDeliveryIds,
    planMappings,
    current: state.current,
    pending: state.pending,
  });
  if (projection.kind === 'replay') return { state, projection };

  const { operation } = projection;
  let current = state.current;
  let pending = state.pending;
  let status = state.status;

  switch (operation.kind) {
    case 'set':
      current = { plan: operation.plan, effectiveFrom: operation.effectiveAt };
      pending = null;
      status = 'active';
      break;
    case 'schedule':
      current = { ...operation.current };
      pending = {
        changeId: operation.changeId,
        effectiveAt: operation.effectiveAt,
        plan: operation.plan,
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

  return {
    projection,
    state: {
      current,
      pending,
      status,
      appliedDeliveryIds: [...state.appliedDeliveryIds, projection.deliveryId],
      operationLog: [
        ...state.operationLog,
        { deliveryId: projection.deliveryId, kind: operation.kind },
      ],
    },
  };
}

function toLocalSubscription(
  state: LedgerState,
  scope: MarketplaceActionsFixture['scope'],
): Subscription[] {
  if (state.current === null || state.status === null) return [];
  return [
    {
      subscriptionId: scope.subscriptionId,
      tenantId: scope.tenantId,
      billingAccountId: scope.billingAccountId,
      plan: state.current.plan,
      status: state.status,
      scheduled:
        state.pending === null
          ? null
          : {
              kind: 'plan',
              plan: state.pending.plan,
              effectiveAt: state.pending.effectiveAt,
            },
    },
  ];
}

function pagedReader(rows: readonly Subscription[], pageSize = 1, failAtCursor?: string): Reader {
  return async (cursor) => {
    if (failAtCursor !== undefined && cursor === failAtCursor) {
      throw new Error(`Simulated unavailable page at cursor ${cursor}`);
    }
    const offset = cursor === null ? 0 : Number(cursor);
    const items = rows.slice(offset, offset + pageSize);
    const nextOffset = offset + pageSize;
    return {
      items,
      nextCursor: nextOffset < rows.length ? String(nextOffset) : null,
    };
  };
}

describe('Marketplace synthetic action sequence', () => {
  it('marks the fixture as synthetic and covers all five actions', () => {
    const fixture = loadFixture();
    expect(fixture.synthetic).toBe(true);
    expect(fixture.notice.toLowerCase()).toContain('synthetic');
    expect(fixture.steps.map((step) => step.observation.action)).toEqual([
      'purchased',
      'pending_change',
      'pending_change_cancelled',
      'changed',
      'cancelled',
    ]);
  });

  it('replays all five actions with duplicate deliveries and checks each step via paged drift report', async () => {
    const fixture = loadFixture();
    let ledger = emptyLedger();

    for (const [index, step] of fixture.steps.entries()) {
      const applied = applyObservation(
        ledger,
        fixture.scope.subscriptionId,
        fixture.planMappings,
        step.observation,
      );
      expect(applied.projection).toMatchObject({
        kind: 'change',
        deliveryId: step.observation.deliveryId,
        subscriptionId: fixture.scope.subscriptionId,
        operation: { kind: step.expectedOperation },
      });
      ledger = applied.state;

      const beforeReplay = structuredClone(ledger);
      const duplicate = applyObservation(
        ledger,
        fixture.scope.subscriptionId,
        fixture.planMappings,
        step.observation,
      );
      expect(duplicate.projection).toEqual({
        kind: 'replay',
        deliveryId: step.observation.deliveryId,
        subscriptionId: fixture.scope.subscriptionId,
      });
      expect(duplicate.state).toEqual(beforeReplay);
      expect(duplicate.state.operationLog).toHaveLength(index + 1);
      ledger = duplicate.state;

      const remoteRows = [fixture.decoySubscription, step.expectedRemote];
      const localRows = [...toLocalSubscription(ledger, fixture.scope), fixture.decoySubscription];
      const report = await marketplaceDriftReport({
        runId: `synthetic-seq-step-${index + 1}-${step.id}`,
        marketplace: pagedReader(remoteRows, 1),
        local: pagedReader(localRows, 1),
      });
      expect(report).toEqual({ kind: 'complete', matched: 2, proposals: [] });
    }

    const firstStep = fixture.steps[0]!;
    const beforeStaleReplay = structuredClone(ledger);
    const staleReplay = applyObservation(
      ledger,
      fixture.scope.subscriptionId,
      fixture.planMappings,
      firstStep.observation,
    );
    expect(staleReplay.projection).toEqual({
      kind: 'replay',
      deliveryId: firstStep.observation.deliveryId,
      subscriptionId: fixture.scope.subscriptionId,
    });
    expect(staleReplay.state).toEqual(beforeStaleReplay);
    expect(staleReplay.state.operationLog).toHaveLength(fixture.steps.length);
  });

  it('rejects a mismatched pending change ID without mutating the snapshot or ledger', async () => {
    const fixture = loadFixture();
    let ledger = emptyLedger();

    const purchase = fixture.steps[0]!;
    const pendingDowngrade = fixture.steps[1]!;
    ledger = applyObservation(
      ledger,
      fixture.scope.subscriptionId,
      fixture.planMappings,
      purchase.observation,
    ).state;
    ledger = applyObservation(
      ledger,
      fixture.scope.subscriptionId,
      fixture.planMappings,
      pendingDowngrade.observation,
    ).state;

    const beforeMismatch = structuredClone(ledger);
    expect(() =>
      applyObservation(
        ledger,
        fixture.scope.subscriptionId,
        fixture.planMappings,
        fixture.mismatchedPendingChangeCancel,
      ),
    ).toThrow('Pending change mismatch');
    expect(ledger).toEqual(beforeMismatch);
    expect(ledger.appliedDeliveryIds).not.toContain(
      fixture.mismatchedPendingChangeCancel.deliveryId,
    );
    expect(ledger.operationLog).toHaveLength(2);

    const report = await marketplaceDriftReport({
      runId: 'synthetic-seq-after-mismatch',
      marketplace: pagedReader([fixture.decoySubscription, pendingDowngrade.expectedRemote], 1),
      local: pagedReader(
        [...toLocalSubscription(ledger, fixture.scope), fixture.decoySubscription],
        1,
      ),
    });
    expect(report).toEqual({ kind: 'complete', matched: 2, proposals: [] });
  });

  it('detects a deliberately divergent remote schedule without false agreement', async () => {
    const fixture = loadFixture();
    let ledger = emptyLedger();

    const purchase = fixture.steps[0]!;
    const pendingDowngrade = fixture.steps[1]!;
    const cancelPending = fixture.steps[2]!;

    ledger = applyObservation(
      ledger,
      fixture.scope.subscriptionId,
      fixture.planMappings,
      purchase.observation,
    ).state;
    ledger = applyObservation(
      ledger,
      fixture.scope.subscriptionId,
      fixture.planMappings,
      pendingDowngrade.observation,
    ).state;

    const remoteWithoutSchedule: Subscription = {
      ...pendingDowngrade.expectedRemote,
      scheduled: null,
    };
    const missingScheduleReport = await marketplaceDriftReport({
      runId: 'synthetic-seq-divergent-remote-missing-schedule',
      marketplace: pagedReader([fixture.decoySubscription, remoteWithoutSchedule], 1),
      local: pagedReader(
        [...toLocalSubscription(ledger, fixture.scope), fixture.decoySubscription],
        1,
      ),
    });
    expect(missingScheduleReport.kind).toBe('complete');
    if (missingScheduleReport.kind === 'complete') {
      expect(missingScheduleReport.matched).toBe(1);
      expect(missingScheduleReport.proposals).toHaveLength(1);
      expect(missingScheduleReport.proposals[0]).toMatchObject({
        reason: 'mismatched',
        differences: ['scheduled'],
        scope: fixture.scope,
        quarantine: true,
        alert: true,
      });
    }

    ledger = applyObservation(
      ledger,
      fixture.scope.subscriptionId,
      fixture.planMappings,
      cancelPending.observation,
    ).state;

    const remoteStaleScheduleReport = await marketplaceDriftReport({
      runId: 'synthetic-seq-divergent-remote-stale-schedule',
      marketplace: pagedReader([fixture.decoySubscription, pendingDowngrade.expectedRemote], 1),
      local: pagedReader(
        [...toLocalSubscription(ledger, fixture.scope), fixture.decoySubscription],
        1,
      ),
    });
    expect(remoteStaleScheduleReport.kind).toBe('complete');
    if (remoteStaleScheduleReport.kind === 'complete') {
      expect(remoteStaleScheduleReport.matched).toBe(1);
      expect(remoteStaleScheduleReport.proposals).toHaveLength(1);
      expect(remoteStaleScheduleReport.proposals[0]).toMatchObject({
        reason: 'mismatched',
        differences: ['scheduled'],
        scope: fixture.scope,
        quarantine: true,
        alert: true,
      });
    }
  });

  it('reports unavailable instead of false agreement when a subsequent page fails', async () => {
    const fixture = loadFixture();
    let ledger = emptyLedger();

    const purchase = fixture.steps[0]!;
    ledger = applyObservation(
      ledger,
      fixture.scope.subscriptionId,
      fixture.planMappings,
      purchase.observation,
    ).state;

    const remoteRows = [fixture.decoySubscription, purchase.expectedRemote];
    const localRows = [...toLocalSubscription(ledger, fixture.scope), fixture.decoySubscription];

    const marketplaceUnavailable = await marketplaceDriftReport({
      runId: 'synthetic-seq-remote-page-unavailable',
      marketplace: pagedReader(remoteRows, 1, '1'),
      local: pagedReader(localRows, 1),
    });
    expect(marketplaceUnavailable).toEqual({ kind: 'unavailable', source: 'marketplace' });

    const localUnavailable = await marketplaceDriftReport({
      runId: 'synthetic-seq-local-page-unavailable',
      marketplace: pagedReader(remoteRows, 1),
      local: pagedReader(localRows, 1, '1'),
    });
    expect(localUnavailable).toEqual({ kind: 'unavailable', source: 'local' });
  });
});
