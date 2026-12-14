import { createHash } from 'node:crypto';
import {
  PaymentEventStoreError,
  type PaymentWriteResult,
  type ReconciliationRecordInput,
} from '@ctr/db';

/**
 * Stripe subscription reconciliation.
 *
 * Compares local subscription state with what the processor API reports and records one
 * reconciliation outcome per processor subscription id per run. The run id is part of the
 * reconciliation key. A retried run reports already written outcomes as `replayed` only
 * when the observation is unchanged; if processor state or local claims changed, the
 * sink refuses the new outcome as a `conflict`, which is counted in `sinkFailed` and is
 * never a replay. A changed snapshot needs a new run id.
 *
 * A sink failure (`conflict`, `invalid`, `unsafe_role`, `unavailable`) is counted for that
 * subscription and the run continues with the remaining subscriptions; only an abort or
 * invalid input stops a run. A `duplicate` outcome is always unattributed, and the
 * checked payment store currently cannot persist any row (see
 * docs/architecture/payment-events.md), so with that store every write is reported in
 * `sinkFailed.unavailable`.
 *
 * This job only reports drift: it never changes local subscriptions or entitlements,
 * because access changes come only from verified events.
 */

export type LocalSubscriptionStatus =
  'trialing' | 'active' | 'past_due' | 'pending_change' | 'cancelled' | 'expired';

export interface LocalSubscriptionState {
  readonly tenantId: string;
  readonly billingAccountId: string;
  /** The processor's subscription id, for example `sub_...`. */
  readonly processorSubscriptionId: string;
  readonly status: LocalSubscriptionStatus;
  readonly quantity: number;
}

export interface ProcessorSubscription {
  readonly id: string;
  readonly status: string;
  readonly quantity: number;
}

export interface ProcessorSubscriptionClient {
  /** Resolves `undefined` when the processor has no such subscription. */
  retrieveSubscription(
    id: string,
    signal?: AbortSignal,
  ): Promise<ProcessorSubscription | undefined>;
}

export interface ReconciliationSink {
  recordReconciliation(input: ReconciliationRecordInput): Promise<PaymentWriteResult>;
}

/**
 * Stripe subscription status to the local status of migration 0004. `incomplete` and
 * `paused` have no local equivalent, so they always reconcile as mismatched.
 */
const STRIPE_STATUS: Readonly<Record<string, LocalSubscriptionStatus>> = Object.freeze({
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'past_due',
  canceled: 'cancelled',
  incomplete_expired: 'expired',
});

export function localStatusForStripe(status: string): LocalSubscriptionStatus | undefined {
  return Object.hasOwn(STRIPE_STATUS, status) ? STRIPE_STATUS[status] : undefined;
}

function statusMatches(local: LocalSubscriptionStatus, processor: string): boolean {
  const mapped = localStatusForStripe(processor);
  // A scheduled change keeps the processor subscription active until it applies.
  return mapped === local || (local === 'pending_change' && mapped === 'active');
}

type PaymentEventStoreErrorReason = PaymentEventStoreError['reason'];

/**
 * Per-run counts. Each processor subscription id is counted exactly once: in one of the
 * outcome counts when written, `replayed` when an identical outcome already existed,
 * `failed` when the processor could not be asked, or `sinkFailed` by reason when the
 * outcome could not be persisted.
 */
export interface ReconciliationSummary {
  readonly matched: number;
  readonly mismatched: number;
  readonly missing: number;
  readonly duplicate: number;
  /** Subscriptions the processor could not be asked about; no outcome was recorded. */
  readonly failed: number;
  /** Outcomes this run had already written before a retry. */
  readonly replayed: number;
  /**
   * Outcomes the sink refused, by `PaymentEventStoreError` reason; nothing was recorded.
   * Any other sink error counts as `unavailable`. `conflict` means a different outcome is
   * already stored under this run's key, so the observation changed within the run id.
   */
  readonly sinkFailed: Readonly<Record<PaymentEventStoreErrorReason, number>>;
}

function sinkFailureReason(error: unknown): PaymentEventStoreErrorReason {
  return error instanceof PaymentEventStoreError ? error.reason : 'unavailable';
}

const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,250}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PROCESSOR_STATUSES = new Set([
  'trialing',
  'active',
  'past_due',
  'unpaid',
  'canceled',
  'incomplete_expired',
  'incomplete',
  'paused',
]);
const LOCAL_STATUSES = new Set([
  'trialing',
  'active',
  'past_due',
  'pending_change',
  'cancelled',
  'expired',
]);
const quantityIsValid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

const RUN_ID = /^[A-Za-z0-9_.:-]{1,64}$/;

export async function reconcileStripeSubscriptions(options: {
  readonly runId: string;
  readonly subscriptions: readonly LocalSubscriptionState[];
  readonly processor: ProcessorSubscriptionClient;
  readonly sink: ReconciliationSink;
  readonly signal?: AbortSignal;
}): Promise<ReconciliationSummary> {
  if (!RUN_ID.test(options.runId)) throw new Error('Invalid reconciliation run id');
  const counts = { matched: 0, mismatched: 0, missing: 0, duplicate: 0, failed: 0, replayed: 0 };
  const sinkFailed = { conflict: 0, invalid: 0, unsafe_role: 0, unavailable: 0 };
  const claimsById = new Map<string, { first: LocalSubscriptionState; claims: string[] }>();
  for (const local of options.subscriptions) {
    options.signal?.throwIfAborted();
    const id = local.processorSubscriptionId;
    if (
      !SUBSCRIPTION_ID.test(id) ||
      !UUID.test(local.tenantId) ||
      !UUID.test(local.billingAccountId) ||
      !LOCAL_STATUSES.has(local.status) ||
      !quantityIsValid(local.quantity) ||
      local.quantity === 0 ||
      `stripe:subscription:${id}:${options.runId}`.length > 255
    )
      throw new Error('Invalid local subscription');
    const claim = JSON.stringify([
      local.tenantId,
      local.billingAccountId,
      local.status,
      local.quantity,
    ]);
    const claims = claimsById.get(id);
    if (claims) claims.claims.push(claim);
    else claimsById.set(id, { first: { ...local }, claims: [claim] });
  }

  for (const [id, { first: local, claims }] of [...claimsById.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    options.signal?.throwIfAborted();
    const base = {
      provider: 'stripe' as const,
      reconciliationKey: `stripe:subscription:${id}:${options.runId}`,
      objectType: 'subscription' as const,
      objectId: id,
    };
    let input: ReconciliationRecordInput;
    if (claims.length > 1) {
      input = {
        ...base,
        outcome: 'duplicate',
        details: {
          runId: options.runId,
          claimCount: claims.length,
          claimDigest: createHash('sha256').update(JSON.stringify(claims.sort())).digest('hex'),
        },
      };
    } else {
      const attribution = { tenantId: local.tenantId, billingAccountId: local.billingAccountId };
      const localView = { status: local.status, quantity: local.quantity };
      let remote: ProcessorSubscription | undefined;
      try {
        remote = await options.processor.retrieveSubscription(id, options.signal);
        if (
          remote !== undefined &&
          (!remote ||
            remote.id !== id ||
            !PROCESSOR_STATUSES.has(remote.status) ||
            !quantityIsValid(remote.quantity))
        )
          throw new Error('Processor response is malformed');
      } catch {
        options.signal?.throwIfAborted();
        counts.failed += 1;
        continue;
      }
      if (!remote) {
        input = {
          ...base,
          ...attribution,
          outcome: 'missing',
          details: { runId: options.runId, local: localView },
        };
      } else {
        const differences = [
          ...(statusMatches(localView.status, remote.status) ? [] : ['status']),
          ...(remote.quantity === localView.quantity ? [] : ['quantity']),
        ];
        input = {
          ...base,
          ...attribution,
          outcome: differences.length === 0 ? 'matched' : 'mismatched',
          details: {
            runId: options.runId,
            local: localView,
            processor: { status: remote.status, quantity: remote.quantity },
            differences,
          },
        };
      }
    }
    let written: PaymentWriteResult;
    try {
      written = await options.sink.recordReconciliation(input);
    } catch (error) {
      options.signal?.throwIfAborted();
      sinkFailed[sinkFailureReason(error)] += 1;
      continue;
    }
    if (written.outcome === 'duplicate') counts.replayed += 1;
    else counts[input.outcome as 'matched' | 'mismatched' | 'missing' | 'duplicate'] += 1;
  }
  return { ...counts, sinkFailed };
}

const MAX_RESPONSE_BYTES = 256 * 1024;

async function readProcessorBody(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('Processor response is malformed');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_RESPONSE_BYTES) throw new Error('Processor response is malformed');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a 404 body is Stripe's `{ error: { code: 'resource_missing' } }`. */
async function isResourceMissing(response: Response): Promise<boolean> {
  try {
    const body = await readProcessorBody(response);
    return object(body) && object(body['error']) && body['error']['code'] === 'resource_missing';
  } catch {
    return false;
  }
}

/**
 * Stripe API version sent as `Stripe-Version` on every request, so the response shape does
 * not follow the account's default version. The parser relies only on subscription `id`,
 * `status`, `items.has_more` and `items.data[].quantity`, which this version returns.
 * Change it deliberately, together with the response tests. It does not govern webhook
 * bodies, which follow the endpoint's configured API version (see `stripeSubscriptionId` in
 * apps/api).
 */
export const STRIPE_API_VERSION = '2025-03-31.basil';

/** Bounded, read-only client. All HTTP calls use the injected transport. */
export function createStripeSubscriptionClient(options: {
  readonly apiKey: string;
  readonly fetch: typeof fetch;
  readonly baseUrl?: string;
}): ProcessorSubscriptionClient {
  let baseUrl: string;
  try {
    const parsed = new URL(options.baseUrl ?? 'https://api.stripe.com');
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.pathname !== '/' ||
      !options.apiKey ||
      /[\r\n]/.test(options.apiKey)
    )
      throw new Error();
    baseUrl = parsed.origin;
  } catch {
    throw new Error('Invalid processor client configuration');
  }
  return {
    async retrieveSubscription(id, signal) {
      if (!SUBSCRIPTION_ID.test(id)) throw new Error('Invalid processor subscription id');
      const deadline = AbortSignal.timeout(10_000);
      const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
      let response: Response;
      try {
        response = await options.fetch(`${baseUrl}/v1/subscriptions/${id}`, {
          headers: {
            authorization: `Bearer ${options.apiKey}`,
            'stripe-version': STRIPE_API_VERSION,
          },
          redirect: 'error',
          signal: requestSignal,
        });
      } catch {
        throw new Error('Processor request unavailable');
      }
      // Only Stripe's `resource_missing` error establishes that the subscription does not
      // exist. Any other 404 (for example a proxy or a wrong base URL) is a failure.
      if (!response.redirected && response.status === 404 && (await isResourceMissing(response)))
        return undefined;
      if (response.redirected || !response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Processor request failed with status ${response.status}`);
      }
      try {
        const body = await readProcessorBody(response);
        if (
          !object(body) ||
          body['id'] !== id ||
          typeof body['status'] !== 'string' ||
          !PROCESSOR_STATUSES.has(body['status']) ||
          !object(body['items'])
        )
          throw new Error();
        const items = body['items'];
        // Paginated or empty results cannot establish the full subscription quantity.
        if (
          items['has_more'] !== false ||
          !Array.isArray(items['data']) ||
          items['data'].length === 0
        )
          throw new Error();
        let quantity = 0;
        for (const item of items['data']) {
          if (!object(item) || !quantityIsValid(item['quantity'])) throw new Error();
          quantity += item['quantity'];
          if (!quantityIsValid(quantity)) throw new Error();
        }
        return { id, status: body['status'], quantity };
      } catch {
        // JSON parser and transport errors may include raw bodies or credentials.
        throw new Error('Processor response is malformed');
      }
    },
  };
}
