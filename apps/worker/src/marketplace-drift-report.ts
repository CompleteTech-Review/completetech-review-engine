import { createHash } from 'node:crypto';

/** Both readers provide the same normalized plan and status vocabulary. */
export interface Subscription {
  readonly subscriptionId: string;
  readonly tenantId: string;
  readonly billingAccountId: string;
  readonly plan: string;
  readonly status: 'active' | 'trialing' | 'past_due' | 'cancelled' | 'expired';
  readonly scheduled:
    | { readonly kind: 'plan'; readonly plan: string; readonly effectiveAt: number }
    | { readonly kind: 'cancel'; readonly effectiveAt: number }
    | null;
}
export type Reader = (
  cursor: string | null,
) => Promise<{ readonly items: readonly Subscription[]; readonly nextCursor: string | null }>;
type Reason = 'missing_local' | 'unexpected_local' | 'mismatched' | 'ambiguous';
type Scope = {
  readonly subscriptionId: string;
  readonly tenantId?: string;
  readonly billingAccountId?: string;
};
export interface Proposal {
  readonly id: string;
  readonly reason: Reason;
  readonly scope: Scope;
  readonly differences: readonly string[];
  readonly quarantine: boolean;
  readonly alert: true;
}
export type DriftReport =
  | { readonly kind: 'unavailable'; readonly source: 'marketplace' | 'local' }
  | {
      readonly kind: 'complete';
      readonly matched: number;
      readonly proposals: readonly Proposal[];
    };

const validId = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 256 && s.trim() === s;
const statuses = new Set(['active', 'trialing', 'past_due', 'cancelled', 'expired']);
function snapshot(value: Subscription): Subscription {
  if (
    !value ||
    !validId(value.subscriptionId) ||
    !validId(value.tenantId) ||
    !validId(value.billingAccountId) ||
    !validId(value.plan) ||
    !statuses.has(value.status)
  )
    throw new Error('Invalid subscription');
  const s = value.scheduled;
  if (
    s !== null &&
    (!s ||
      !Number.isSafeInteger(s.effectiveAt) ||
      (s.kind !== 'cancel' && (s.kind !== 'plan' || !validId(s.plan))))
  )
    throw new Error('Invalid schedule');
  return {
    subscriptionId: value.subscriptionId,
    tenantId: value.tenantId,
    billingAccountId: value.billingAccountId,
    plan: value.plan,
    status: value.status,
    scheduled:
      s === null
        ? null
        : s.kind === 'plan'
          ? { kind: 'plan', plan: s.plan, effectiveAt: s.effectiveAt }
          : { kind: 'cancel', effectiveAt: s.effectiveAt },
  };
}
async function readAll(reader: Reader): Promise<Subscription[]> {
  const rows: Subscription[] = [];
  const cursors = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < 10000; page++) {
    const result = await reader(cursor);
    if (
      !result ||
      !Array.isArray(result.items) ||
      !(result.nextCursor === null || validId(result.nextCursor))
    )
      throw new Error('Invalid page');
    for (const item of result.items) rows.push(snapshot(item));
    if (result.nextCursor === null) return rows;
    if (cursors.has(result.nextCursor)) throw new Error('Repeated cursor');
    cursors.add(result.nextCursor);
    cursor = result.nextCursor;
  }
  throw new Error('Page limit exceeded');
}
function group(rows: Subscription[]): Map<string, Subscription[]> {
  const result = new Map<string, Subscription[]>();
  for (const row of rows) {
    const existing = result.get(row.subscriptionId);
    if (existing) existing.push(row);
    else result.set(row.subscriptionId, [row]);
  }
  return result;
}
function scheduledEqual(a: Subscription['scheduled'], b: Subscription['scheduled']): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.kind === b.kind &&
    a.effectiveAt === b.effectiveAt &&
    (a.kind !== 'plan' || (b.kind === 'plan' && a.plan === b.plan))
  );
}
/** Reads complete inventories and returns proposals; performs no writes or access changes. */
export async function marketplaceDriftReport(options: {
  readonly runId: string;
  readonly marketplace: Reader;
  readonly local: Reader;
}): Promise<DriftReport> {
  const { runId, marketplace: marketplaceReader, local: localReader } = options;
  if (!validId(runId)) throw new Error('Invalid run id');
  let marketplace: Subscription[];
  let local: Subscription[];
  try {
    marketplace = await readAll(marketplaceReader);
  } catch {
    return { kind: 'unavailable', source: 'marketplace' };
  }
  try {
    local = await readAll(localReader);
  } catch {
    return { kind: 'unavailable', source: 'local' };
  }
  const remoteGroups = group(marketplace);
  const localGroups = group(local);
  const ids = [...new Set([...remoteGroups.keys(), ...localGroups.keys()])].sort();
  const proposals: Proposal[] = [];
  let matched = 0;
  for (const subscriptionId of ids) {
    const remotes = remoteGroups.get(subscriptionId) ?? [];
    const locals = localGroups.get(subscriptionId) ?? [];
    const remote = remotes[0];
    const current = locals[0];
    let reason: Reason;
    let differences: string[] = [];
    const ambiguous =
      remotes.length > 1 ||
      locals.length > 1 ||
      (!!remote &&
        !!current &&
        (remote.tenantId !== current.tenantId ||
          remote.billingAccountId !== current.billingAccountId));
    if (ambiguous) reason = 'ambiguous';
    else if (!current) reason = 'missing_local';
    else if (!remote) reason = 'unexpected_local';
    else {
      differences = [
        ...(remote.plan === current.plan ? [] : ['plan']),
        ...(remote.status === current.status ? [] : ['status']),
        ...(scheduledEqual(remote.scheduled, current.scheduled) ? [] : ['scheduled']),
      ];
      if (differences.length === 0) {
        matched++;
        continue;
      }
      reason = 'mismatched';
    }
    const claim = current ?? remote;
    if (!claim) throw new Error('Missing claim');
    const scope: Scope = ambiguous
      ? { subscriptionId }
      : { subscriptionId, tenantId: claim.tenantId, billingAccountId: claim.billingAccountId };
    const id = createHash('sha256')
      .update(JSON.stringify(['marketplace-drift-v1', runId, subscriptionId]))
      .digest('hex');
    proposals.push({ id, reason, scope, differences, quarantine: !ambiguous, alert: true });
  }
  return { kind: 'complete', matched, proposals };
}
