/** Finds proven cycles in caller-normalized retry error routing. */
export const RETRY_ERROR_ROUTE_CYCLES_VERSION = '1.0.0';
const LIMIT = 1000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryErrorRouteSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryErrorRoute {
  readonly policyId: string;
  readonly handlerId: string;
  readonly errorClass: string;
  readonly classification: 'retryable' | 'terminal' | 'unknown';
  /** null is an explicit exit; undefined means the link was not resolved. */
  readonly nextHandlerId?: string | null;
  /** null is an explicit exit; undefined means reclassification is unknown. */
  readonly reclassifiesTo?: string | null;
  readonly counterBehavior: 'reset' | 'inherit' | 'unknown';
  readonly source: RetryErrorRouteSource;
}

export interface RetryErrorRoutePolicy {
  readonly policyId: string;
  readonly sharedBound: 'established' | 'not-established' | 'unknown';
}

export interface RetryErrorRouteCycleInput {
  readonly policies: readonly RetryErrorRoutePolicy[];
  readonly routes: readonly RetryErrorRoute[];
}

export interface RetryErrorRouteCycle {
  readonly policyId: string;
  readonly witness: readonly string[];
  readonly sources: readonly RetryErrorRouteSource[];
}

export interface RetryErrorRouteDiagnostic {
  readonly code:
    | 'terminal'
    | 'uncertain-link'
    | 'unknown-classification'
    | 'counter-not-reset'
    | 'shared-bound-unknown';
  readonly policyId: string;
  readonly handlerId: string;
  readonly errorClass: string;
  readonly source: RetryErrorRouteSource;
  readonly message: string;
  readonly evidenceLevel: 'static_tool';
}

export interface RetryErrorRouteCycleResult {
  readonly checkerVersion: typeof RETRY_ERROR_ROUTE_CYCLES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly cycles: readonly RetryErrorRouteCycle[];
  readonly diagnostics: readonly RetryErrorRouteDiagnostic[];
}

type State = RetryErrorRoute;
const key = (policy: string, handler: string, error: string) =>
  JSON.stringify([policy, handler, error]);
const label = (route: State) => `${route.handlerId}:${route.errorClass}`;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const comparePath = (a: readonly string[], b: readonly string[]) => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compare(a[i]!, b[i]!);
    if (order) return order;
  }
  return a.length - b.length;
};

function validSource(value: unknown): value is RetryErrorRouteSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryErrorRouteSource;
  return (
    ID.test(source.repository) &&
    ID.test(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validate(input: RetryErrorRouteCycleInput): void {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.policies) ||
    !Array.isArray(input.routes) ||
    input.policies.length > LIMIT ||
    input.routes.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const policies = new Set<string>();
  for (const policy of input.policies) {
    if (
      !policy ||
      typeof policy !== 'object' ||
      !ID.test(policy.policyId) ||
      !['established', 'not-established', 'unknown'].includes(policy.sharedBound) ||
      policies.has(policy.policyId)
    )
      throw new Error('invalid normalized input');
    policies.add(policy.policyId);
  }
  const routes = new Set<string>();
  for (const route of input.routes) {
    if (
      !route ||
      typeof route !== 'object' ||
      !policies.has(route.policyId) ||
      !ID.test(route.handlerId) ||
      !ID.test(route.errorClass) ||
      !['retryable', 'terminal', 'unknown'].includes(route.classification) ||
      !['reset', 'inherit', 'unknown'].includes(route.counterBehavior) ||
      !validSource(route.source) ||
      (route.nextHandlerId !== undefined &&
        route.nextHandlerId !== null &&
        !ID.test(route.nextHandlerId)) ||
      (route.reclassifiesTo !== undefined &&
        route.reclassifiesTo !== null &&
        !ID.test(route.reclassifiesTo))
    )
      throw new Error('invalid normalized input');
    const routeKey = key(route.policyId, route.handlerId, route.errorClass);
    if (routes.has(routeKey)) throw new Error('invalid normalized input');
    routes.add(routeKey);
  }
}

/** Analyze only explicit, caller-normalized route facts; no source or runtime inspection occurs. */
export function analyzeRetryErrorRouteCycles(
  input: RetryErrorRouteCycleInput,
): RetryErrorRouteCycleResult {
  validate(input);
  const byKey = new Map(
    input.routes.map((route) => [key(route.policyId, route.handlerId, route.errorClass), route]),
  );
  const policyMap = new Map(input.policies.map((policy) => [policy.policyId, policy]));
  const diagnostics: RetryErrorRouteDiagnostic[] = [];
  const emit = (code: RetryErrorRouteDiagnostic['code'], route: State, message: string) =>
    diagnostics.push({
      code,
      policyId: route.policyId,
      handlerId: route.handlerId,
      errorClass: route.errorClass,
      source: { ...route.source },
      message,
      evidenceLevel: 'static_tool',
    });
  const next = new Map<string, State>();
  for (const route of input.routes) {
    if (route.classification === 'terminal') {
      emit('terminal', route, 'Terminal classification ends this route.');
      continue;
    }
    if (route.classification === 'unknown') {
      emit(
        'unknown-classification',
        route,
        'Error classification is incomplete; a retry cycle cannot be proven.',
      );
      if (route.nextHandlerId === undefined || route.reclassifiesTo === undefined)
        emit('uncertain-link', route, 'Next handler or reclassified error is unresolved.');
      continue;
    }
    if (route.nextHandlerId === undefined || route.reclassifiesTo === undefined) {
      emit('uncertain-link', route, 'Next handler or reclassified error is unresolved.');
      continue;
    }
    if (route.nextHandlerId === null || route.reclassifiesTo === null) continue;
    const target = byKey.get(key(route.policyId, route.nextHandlerId, route.reclassifiesTo));
    if (!target || target.classification === 'unknown') {
      emit(
        'uncertain-link',
        route,
        'The linked retryable handler classification is not established.',
      );
      continue;
    }
    if (target.classification === 'terminal') {
      emit('terminal', route, 'The route reaches a terminal error classification.');
      continue;
    }
    next.set(key(route.policyId, route.handlerId, route.errorClass), target);
    if (route.counterBehavior !== 'reset')
      emit(
        'counter-not-reset',
        route,
        'The transition is not proven to reset its local attempt counter.',
      );
  }

  const cycles: RetryErrorRouteCycle[] = [];
  const globallyDone = new Set<string>();
  const sortedRoutes = [...input.routes].sort((a, b) =>
    compare(key(a.policyId, a.handlerId, a.errorClass), key(b.policyId, b.handlerId, b.errorClass)),
  );
  for (const start of sortedRoutes) {
    const startKey = key(start.policyId, start.handlerId, start.errorClass);
    if (globallyDone.has(startKey)) continue;
    const path: State[] = [];
    const positions = new Map<string, number>();
    let current: State | undefined = start;
    while (current && path.length <= LIMIT) {
      const currentKey = key(current.policyId, current.handlerId, current.errorClass);
      const repeatedAt = positions.get(currentKey);
      if (repeatedAt !== undefined) {
        const ring = path.slice(repeatedAt);
        const policy = policyMap.get(start.policyId)!;
        if (
          ring.every((route) => route.counterBehavior === 'reset') &&
          policy.sharedBound === 'not-established'
        ) {
          const keys = ring.map((route) => key(route.policyId, route.handlerId, route.errorClass));
          let best = keys;
          for (let i = 1; i < keys.length; i++) {
            const rotated = [...keys.slice(i), ...keys.slice(0, i)];
            if (comparePath(rotated, best) < 0) best = rotated;
          }
          const ordered = best.map((id) => byKey.get(id)!);
          const labels = ordered.map(label);
          cycles.push({
            policyId: start.policyId,
            witness: [...labels, labels[0]!],
            sources: ordered.map((route) => ({ ...route.source })),
          });
        } else if (
          ring.every((route) => route.counterBehavior === 'reset') &&
          policy.sharedBound === 'unknown'
        ) {
          for (const route of ring)
            emit('shared-bound-unknown', route, 'A shared attempt bound was not resolved.');
        }
        break;
      }
      if (globallyDone.has(currentKey)) break;
      positions.set(currentKey, path.length);
      path.push(current);
      current = next.get(currentKey);
    }
    for (const route of path)
      globallyDone.add(key(route.policyId, route.handlerId, route.errorClass));
  }
  cycles.sort((a, b) => compare(a.policyId, b.policyId) || comparePath(a.witness, b.witness));
  diagnostics.sort(
    (a, b) =>
      compare(a.policyId, b.policyId) ||
      compare(a.handlerId, b.handlerId) ||
      compare(a.errorClass, b.errorClass) ||
      compare(a.code, b.code),
  );
  return {
    checkerVersion: RETRY_ERROR_ROUTE_CYCLES_VERSION,
    evidenceLevel: 'static_tool',
    cycles,
    diagnostics,
  };
}
