/** Compares caller-normalized condition wait and notification paths; it does not inspect or execute code. */
export const LOCK_WAIT_NOTIFICATION_ORDER_VERSION = '1.0.0';

const SITE_LIMIT = 500;
const POINT_LIMIT = 100;
const GUARD_LIMIT = 100;
const ID_LIMIT = 256;

type WaitMode = 'gap-before-registration' | 'atomic-unlock-and-wait';
type Overlap = 'feasible' | 'uncertain' | 'impossible';

export interface LockWaitGuardInterval {
  readonly guardId: string;
  readonly acquireAt: number;
  readonly releaseAt: number;
}
export interface LockWaitPoint {
  readonly id: string;
  readonly kind:
    | 'predicate-check'
    | 'waiter-registration'
    | 'unlock-and-wait'
    | 'predicate-update'
    | 'notify'
    | 'other';
  readonly predicateId?: string;
  readonly scopeId?: string;
}
export interface LockWaitSite {
  readonly operation: string;
  readonly conditionId: string;
  readonly predicateId: string;
  readonly scopeId: string;
  readonly mode: WaitMode;
  readonly points: readonly LockWaitPoint[];
  readonly guards: readonly LockWaitGuardInterval[];
  readonly complete: boolean;
}
export interface LockNotifyingPath {
  readonly conditionId: string;
  readonly predicateId: string;
  readonly scopeId: string;
  readonly overlap: Overlap;
  readonly points: readonly LockWaitPoint[];
  readonly guards: readonly LockWaitGuardInterval[];
  readonly complete: boolean;
}
export interface LockWaitNotificationSnapshot {
  readonly waits: readonly LockWaitSite[];
  readonly notifyingPaths: readonly LockNotifyingPath[];
}
export interface LockWaitNotificationOrderInput {
  readonly before: LockWaitNotificationSnapshot;
  readonly after: LockWaitNotificationSnapshot;
}
export type LockWaitNotificationDiagnostic =
  | {
      readonly code: 'notification-can-precede-waiter-registration';
      readonly operation: string;
      readonly conditionId: string;
      readonly predicateId: string;
      readonly scopeId: string;
      readonly waitPath: readonly string[];
      readonly notifyingPath: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };
export interface LockWaitNotificationOrderReport {
  readonly validatorVersion: typeof LOCK_WAIT_NOTIFICATION_ORDER_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LockWaitNotificationDiagnostic[];
}

type Site = LockWaitSite | LockNotifyingPath;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
function id(v: unknown): v is string {
  if (typeof v !== 'string' || !v || v.length > ID_LIMIT) return false;
  for (let index = 0; index < v.length; index++) {
    const code = v.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}
function validateSite(raw: unknown, notifying: boolean): Site {
  if (
    !record(raw) ||
    typeof raw.complete !== 'boolean' ||
    !Array.isArray(raw.points) ||
    raw.points.length > POINT_LIMIT ||
    !Array.isArray(raw.guards) ||
    raw.guards.length > GUARD_LIMIT
  )
    return invalid();
  for (const key of ['conditionId', 'predicateId', 'scopeId']) if (!id(raw[key])) return invalid();
  if (notifying) {
    if (!['feasible', 'uncertain', 'impossible'].includes(raw.overlap as string)) return invalid();
  } else if (
    !id(raw.operation) ||
    !['gap-before-registration', 'atomic-unlock-and-wait'].includes(raw.mode as string)
  )
    return invalid();
  const points = raw.points as unknown[];
  const pointIds = new Set<string>();
  for (const p of points) {
    if (
      !record(p) ||
      !id(p.id) ||
      pointIds.has(p.id) ||
      ![
        'predicate-check',
        'waiter-registration',
        'unlock-and-wait',
        'predicate-update',
        'notify',
        'other',
      ].includes(p.kind as string)
    )
      return invalid();
    pointIds.add(p.id);
    if (p.kind === 'predicate-check' || p.kind === 'predicate-update') {
      if (!id(p.predicateId) || !id(p.scopeId)) return invalid();
    }
  }
  const guards: unknown[] = raw.guards;
  for (const g of guards) {
    if (
      !record(g) ||
      !id(g.guardId) ||
      !Number.isSafeInteger(g.acquireAt) ||
      !Number.isSafeInteger(g.releaseAt) ||
      (g.acquireAt as number) < 0 ||
      (g.releaseAt as number) <= (g.acquireAt as number) ||
      (g.releaseAt as number) >= points.length
    )
      return invalid();
  }
  if (notifying) return raw as unknown as LockNotifyingPath;
  return raw as unknown as LockWaitSite;
}
function validateSnapshot(raw: unknown): LockWaitNotificationSnapshot {
  if (
    !record(raw) ||
    !Array.isArray(raw.waits) ||
    raw.waits.length > SITE_LIMIT ||
    !Array.isArray(raw.notifyingPaths) ||
    raw.notifyingPaths.length > SITE_LIMIT
  )
    return invalid();
  return {
    waits: raw.waits.map((v) => validateSite(v, false) as LockWaitSite),
    notifyingPaths: raw.notifyingPaths.map((v) => validateSite(v, true) as LockNotifyingPath),
  };
}
function key(w: LockWaitSite): string {
  return `${w.operation.length}:${w.operation}${w.conditionId.length}:${w.conditionId}${w.predicateId.length}:${w.predicateId}${w.scopeId}`;
}
function hasGap(w: LockWaitSite): { check: number; registration: number } | null {
  if (w.mode !== 'gap-before-registration') return null;
  let check = -1;
  let registration = -1;
  for (let i = 0; i < w.points.length; i++) {
    const p = w.points[i]!;
    if (p.kind === 'predicate-check' && p.predicateId === w.predicateId && p.scopeId === w.scopeId)
      check = i;
    if (p.kind === 'waiter-registration') {
      registration = i;
      break;
    }
  }
  return check >= 0 && registration > check ? { check, registration } : null;
}
function guardCovers(guards: readonly LockWaitGuardInterval[], point: number): Set<string> {
  return new Set(
    guards.filter((g) => g.acquireAt <= point && point < g.releaseAt).map((g) => g.guardId),
  );
}
function matchingUpdate(
  path: LockNotifyingPath,
  wait: LockWaitSite,
  gap: { check: number; registration: number },
): boolean {
  const update = path.points.findIndex(
    (p, i) =>
      p.kind === 'predicate-update' &&
      p.predicateId === wait.predicateId &&
      p.scopeId === wait.scopeId &&
      path.points.slice(i + 1).some((next) => next.kind === 'notify'),
  );
  if (update < 0) return false;
  const updateGuards = guardCovers(path.guards, update);
  const relevantWaitGuards = new Set(wait.guards.map((g) => g.guardId));
  if (![...updateGuards].some((guard) => relevantWaitGuards.has(guard))) return false;
  // Holding a shared guard from the last check through registration closes the interval.
  if (
    wait.guards.some(
      (g) =>
        updateGuards.has(g.guardId) && g.acquireAt <= gap.check && g.releaseAt >= gap.registration,
    )
  )
    return false;
  // A notifier can enter the check-to-registration interval only when the waiter has released every shared guard.
  for (let i = gap.check + 1; i < gap.registration; i++) {
    const held = guardCovers(wait.guards, i);
    if ([...updateGuards].some((guard) => held.has(guard))) return false;
  }
  return true;
}
function detected(
  s: LockWaitNotificationSnapshot,
  wait: LockWaitSite,
): { waitPath: string[]; notifyPath: string[] } | null {
  const gap = hasGap(wait);
  if (!gap) return null;
  for (const path of s.notifyingPaths) {
    if (
      path.conditionId !== wait.conditionId ||
      path.predicateId !== wait.predicateId ||
      path.scopeId !== wait.scopeId ||
      path.overlap !== 'feasible'
    )
      continue;
    if (!matchingUpdate(path, wait, gap)) continue;
    return {
      waitPath: wait.points.slice(gap.check, gap.registration + 1).map((p) => p.id),
      notifyPath: path.points.map((p) => p.id),
    };
  }
  return null;
}
/** Reports only newly modeled check-to-registration windows with a feasible same-predicate update and notification. */
export function compareLockWaitNotificationOrder(
  input: LockWaitNotificationOrderInput,
): LockWaitNotificationOrderReport {
  if (!record(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  const inconclusive = (): LockWaitNotificationOrderReport => ({
    validatorVersion: LOCK_WAIT_NOTIFICATION_ORDER_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  });
  if (
    [...before.waits, ...after.waits, ...before.notifyingPaths, ...after.notifyingPaths].some(
      (s) => !s.complete,
    ) ||
    [...after.notifyingPaths].some((p) => p.overlap === 'uncertain')
  )
    return inconclusive();
  const old = new Set(before.waits.filter((w) => detected(before, w)).map(key));
  const diagnostics: LockWaitNotificationDiagnostic[] = [];
  for (const wait of [...after.waits].sort((a, b) => cmp(key(a), key(b)))) {
    if (old.has(key(wait))) continue;
    const result = detected(after, wait);
    if (!result) continue;
    diagnostics.push({
      code: 'notification-can-precede-waiter-registration',
      operation: wait.operation,
      conditionId: wait.conditionId,
      predicateId: wait.predicateId,
      scopeId: wait.scopeId,
      waitPath: result.waitPath,
      notifyingPath: result.notifyPath,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: LOCK_WAIT_NOTIFICATION_ORDER_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
