/** A normalized observation whose authenticity and subscription attribution were verified upstream. */
type ObservationBase = { readonly deliveryId: string; readonly subscriptionId: string };
export type MarketplaceObservation = ObservationBase &
  (
    | {
        readonly action: 'purchased' | 'changed';
        readonly effectiveAt: number;
        readonly planId: string;
      }
    | { readonly action: 'cancelled'; readonly effectiveAt: number }
    | {
        readonly action: 'pending_change';
        readonly effectiveAt: number;
        readonly planId: string;
        readonly changeId: string;
      }
    | { readonly action: 'pending_change_cancelled'; readonly changeId: string }
  );

type Current = { readonly plan: string; readonly effectiveFrom: number };
type Pending = { readonly changeId: string; readonly effectiveAt: number; readonly plan: string };
export interface ProjectionInput {
  readonly observation: MarketplaceObservation;
  readonly subscriptionId: string;
  readonly appliedDeliveryIds: readonly string[];
  readonly planMappings: Readonly<Record<string, string>>;
  readonly current: Current | null;
  readonly pending: Pending | null;
}

type Operation =
  | { readonly kind: 'set'; readonly effectiveAt: number; readonly plan: string }
  | { readonly kind: 'end'; readonly effectiveAt: number }
  | {
      readonly kind: 'schedule';
      readonly changeId: string;
      readonly effectiveAt: number;
      readonly plan: string;
      readonly current: Current;
    }
  | { readonly kind: 'cancel_schedule'; readonly changeId: string };
export type Projection =
  | { readonly kind: 'replay'; readonly deliveryId: string; readonly subscriptionId: string }
  | {
      readonly kind: 'change';
      readonly deliveryId: string;
      readonly subscriptionId: string;
      readonly operation: Operation;
    };

const validId = (value: string): boolean => typeof value === 'string' && value.trim().length > 0;

/** Pure proposal only; the caller must atomically deduplicate and apply against its snapshot. */
export function projectMarketplaceEntitlementChange(input: ProjectionInput): Projection {
  const { observation: event } = input;
  if (
    !validId(event.deliveryId) ||
    !validId(event.subscriptionId) ||
    !validId(input.subscriptionId) ||
    event.subscriptionId !== input.subscriptionId
  )
    throw new Error('Invalid delivery or subscription identity');
  const identity = { deliveryId: event.deliveryId, subscriptionId: event.subscriptionId };
  if (input.appliedDeliveryIds.includes(event.deliveryId)) return { kind: 'replay', ...identity };
  const mappedPlan = (planId: string): string => {
    const plan = Object.hasOwn(input.planMappings, planId) ? input.planMappings[planId] : undefined;
    if (!validId(planId) || typeof plan !== 'string' || !validId(plan))
      throw new Error('Missing plan mapping');
    return plan;
  };
  if (
    (event.action === 'purchased' ||
      event.action === 'changed' ||
      event.action === 'cancelled' ||
      event.action === 'pending_change') &&
    !Number.isSafeInteger(event.effectiveAt)
  )
    throw new Error('Invalid effective time');
  let operation: Operation;
  switch (event.action) {
    case 'purchased':
    case 'changed':
      operation = { kind: 'set', effectiveAt: event.effectiveAt, plan: mappedPlan(event.planId) };
      break;
    case 'cancelled':
      operation = { kind: 'end', effectiveAt: event.effectiveAt };
      break;
    case 'pending_change':
      if (
        !validId(event.changeId) ||
        !input.current ||
        !validId(input.current.plan) ||
        !Number.isSafeInteger(input.current.effectiveFrom) ||
        event.effectiveAt <= input.current.effectiveFrom ||
        input.pending !== null
      )
        throw new Error('Invalid pending change');
      operation = {
        kind: 'schedule',
        changeId: event.changeId,
        effectiveAt: event.effectiveAt,
        plan: mappedPlan(event.planId),
        current: { ...input.current },
      };
      break;
    case 'pending_change_cancelled':
      if (!validId(event.changeId) || !input.pending || input.pending.changeId !== event.changeId)
        throw new Error('Pending change mismatch');
      operation = { kind: 'cancel_schedule', changeId: event.changeId };
      break;
    default:
      throw new Error('Unknown Marketplace action');
  }
  return { kind: 'change', ...identity, operation };
}
