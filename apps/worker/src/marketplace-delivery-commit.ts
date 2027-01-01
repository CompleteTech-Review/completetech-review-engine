import {
  projectMarketplaceEntitlementChange,
  type MarketplaceObservation,
} from './marketplace-entitlement-change.js';

export interface MarketplaceScope {
  readonly tenantId: string;
  readonly billingAccountId: string;
  readonly subscriptionId: string;
}

export interface MarketplaceState {
  readonly current: { readonly plan: string; readonly effectiveFrom: number } | null;
  readonly pending: {
    readonly changeId: string;
    readonly effectiveAt: number;
    readonly plan: string;
  } | null;
  readonly status: 'active' | 'cancelled' | null;
}

export interface MarketplaceSnapshot {
  readonly revision: number;
  readonly state: MarketplaceState;
  /** Delivery ID to the immutable normalized claim that first used it. */
  readonly deliveries: Readonly<Record<string, string>>;
}

export interface MarketplaceCommit {
  readonly scope: MarketplaceScope;
  readonly expectedRevision: number;
  readonly snapshot: Omit<MarketplaceSnapshot, 'revision'>;
}

export type MarketplaceCommitResult =
  | { readonly kind: 'committed'; readonly revision: number }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'replay'; readonly revision: number }
  | { readonly kind: 'claim_mismatch' };

/** read and commit must use the independently authenticated exact scope. */
export interface MarketplaceAtomicStore {
  read(scope: MarketplaceScope): Promise<MarketplaceSnapshot>;
  /** Atomically compare revision, persist state and delivery identity, and reject claim collisions. */
  commit(input: MarketplaceCommit): Promise<MarketplaceCommitResult>;
}

export type MarketplaceDeliveryResult =
  | { readonly kind: 'applied'; readonly revision: number }
  | { readonly kind: 'replay'; readonly revision: number };

function claimIdentity(event: MarketplaceObservation, scope: MarketplaceScope): string {
  const common = [
    scope.tenantId,
    scope.billingAccountId,
    scope.subscriptionId,
    event.action,
    event.deliveryId,
  ];
  switch (event.action) {
    case 'purchased':
    case 'changed':
      return JSON.stringify([...common, event.subscriptionId, event.effectiveAt, event.planId]);
    case 'cancelled':
      return JSON.stringify([...common, event.subscriptionId, event.effectiveAt]);
    case 'pending_change':
      return JSON.stringify([
        ...common,
        event.subscriptionId,
        event.effectiveAt,
        event.planId,
        event.changeId,
      ]);
    case 'pending_change_cancelled':
      return JSON.stringify([...common, event.subscriptionId, event.changeId]);
  }
}

function applyOperation(
  state: MarketplaceState,
  operation: Extract<
    ReturnType<typeof projectMarketplaceEntitlementChange>,
    { kind: 'change' }
  >['operation'],
): MarketplaceState {
  switch (operation.kind) {
    case 'set':
      return {
        current: { plan: operation.plan, effectiveFrom: operation.effectiveAt },
        pending: null,
        status: 'active',
      };
    case 'schedule':
      return {
        current: { ...operation.current },
        pending: {
          changeId: operation.changeId,
          effectiveAt: operation.effectiveAt,
          plan: operation.plan,
        },
        status: state.status,
      };
    case 'cancel_schedule':
      return { ...state, pending: null };
    case 'end':
      return { ...state, pending: null, status: 'cancelled' };
  }
}

/** Apply one verified normalized delivery with bounded optimistic revision retries. */
export async function commitMarketplaceDelivery(input: {
  readonly store: MarketplaceAtomicStore;
  readonly scope: MarketplaceScope;
  readonly observation: MarketplaceObservation;
  readonly planMappings: Readonly<Record<string, string>>;
  readonly maxRevisionConflicts?: number;
}): Promise<MarketplaceDeliveryResult> {
  const limit = input.maxRevisionConflicts ?? 4;
  if (!Number.isSafeInteger(limit) || limit < 0 || limit > 20)
    throw new Error('Invalid conflict limit');
  const { scope, observation } = input;
  if (!scope.tenantId.trim() || !scope.billingAccountId.trim() || !scope.subscriptionId.trim())
    throw new Error('Invalid verified Marketplace scope');
  if (scope.subscriptionId !== observation.subscriptionId)
    throw new Error('Marketplace subscription scope mismatch');
  const identity = claimIdentity(observation, scope);

  for (let conflict = 0; conflict <= limit; conflict += 1) {
    const snapshot = await input.store.read(scope);
    const prior = snapshot.deliveries[observation.deliveryId];
    if (prior !== undefined) {
      if (prior !== identity) throw new Error('Marketplace delivery claim mismatch');
      return { kind: 'replay', revision: snapshot.revision };
    }
    const projection = projectMarketplaceEntitlementChange({
      observation,
      subscriptionId: scope.subscriptionId,
      appliedDeliveryIds: Object.keys(snapshot.deliveries),
      planMappings: input.planMappings,
      current: snapshot.state.current,
      pending: snapshot.state.pending,
    });
    if (projection.kind === 'replay') return { kind: 'replay', revision: snapshot.revision };
    const deliveries = { ...snapshot.deliveries, [observation.deliveryId]: identity };
    let result: MarketplaceCommitResult;
    try {
      result = await input.store.commit({
        scope,
        expectedRevision: snapshot.revision,
        snapshot: { state: applyOperation(snapshot.state, projection.operation), deliveries },
      });
    } catch (error) {
      // A transport error can follow a successful durable commit. Read back by
      // immutable identity before deciding whether the operation needs retry.
      const confirmed = await input.store.read(scope);
      const claim = confirmed.deliveries[observation.deliveryId];
      if (claim === identity) return { kind: 'replay', revision: confirmed.revision };
      if (claim !== undefined)
        throw new Error('Marketplace delivery claim mismatch', { cause: error });
      throw error;
    }
    if (result.kind === 'committed') return { kind: 'applied', revision: result.revision };
    if (result.kind === 'replay') return { kind: 'replay', revision: result.revision };
    if (result.kind === 'claim_mismatch') throw new Error('Marketplace delivery claim mismatch');
    if (conflict === limit) throw new Error('Marketplace revision conflict limit exceeded');
  }
  throw new Error('Marketplace revision conflict limit exceeded');
}
