import type { ErrorClassification, RetrySource } from './retry-policy-validation.js';
import type {
  RetryErrorTranslation,
  RetryWrapperClassification,
  RetryWrapperPolicy,
} from './retry-terminal-wrapper-propagation.js';

export const RETRY_CLASSIFICATION_WRAPPER_LOSS_VERSION = '1.0.0';
const LIMIT = 1000;

type Leaf = Pick<RetryWrapperClassification, 'operation' | 'layer' | 'error'>;

export interface RetryWrapperSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly leaves: readonly Leaf[];
  readonly policies: readonly RetryWrapperPolicy[];
  readonly translations: readonly RetryErrorTranslation[];
  readonly classifications: readonly RetryWrapperClassification[];
}

type Exposed = Required<ErrorClassification>;
type Unresolved = 'cyclic-mapping' | 'inconclusive';
export type RetryWrapperLossDiagnostic = {
  readonly operation: string;
  readonly policyId: string;
  readonly leafLayer: string;
  readonly leafError: string;
  readonly evidenceLevel: 'static_tool';
} & (
  | { readonly code: Unresolved }
  | {
      readonly code: 'retry-lost-after-wrapping';
      readonly before: Exposed;
      readonly after: Exposed;
      readonly firstChangedMapping: RetrySource;
    }
);

function invalid(): never {
  throw new Error('invalid normalized input');
}

const record = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
const identifier = (v: unknown) =>
  typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(v);
const key = (operation: string, layer: string, error: string) =>
  JSON.stringify([operation, layer, error]);

function coordinates(
  snapshot: RetryWrapperSnapshot,
  source?: RetrySource,
): RetrySource | undefined {
  if (source === undefined) return undefined;
  if (!record(source)) return invalid();
  const { repository, revision, path, line } = source;
  if (
    repository !== snapshot.repository ||
    revision !== snapshot.revision ||
    typeof path !== 'string' ||
    path.length > 512 ||
    !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(path) ||
    !Number.isSafeInteger(line) ||
    line <= 0
  )
    return invalid();
  return { repository, revision, path, line };
}

type Policy = {
  readonly id: string;
  readonly layer: string;
  readonly retryOn: ReadonlySet<string>;
  readonly source: RetrySource | undefined;
};
type Mapping = { target: string; source: RetrySource };

// A conflicting or uncertain observation invalidates this node for every incoming leaf.
// For equivalent observations, retain a stable representative source.
function observe<T extends { source: RetrySource }>(
  index: Map<string, T | null>,
  node: string,
  observation: T | null,
  equivalent: (a: T, b: T) => boolean,
) {
  const prior = index.get(node);
  if (prior === null || !observation || (prior && !equivalent(prior, observation))) {
    index.set(node, null);
  } else if (
    !prior ||
    observation.source.path < prior.source.path ||
    (observation.source.path === prior.source.path && observation.source.line < prior.source.line)
  ) {
    index.set(node, observation);
  }
}

function indexSnapshot(snapshot: RetryWrapperSnapshot) {
  if (
    !record(snapshot) ||
    snapshot.complete !== true ||
    !identifier(snapshot.repository) ||
    !identifier(snapshot.revision)
  )
    return invalid();
  for (const list of [
    snapshot.leaves,
    snapshot.policies,
    snapshot.translations,
    snapshot.classifications,
  ]) {
    if (!Array.isArray(list) || list.length > LIMIT) return invalid();
  }

  const policies = new Map<string, Policy>();
  let entries = 0;
  for (const p of snapshot.policies) {
    if (
      !record(p) ||
      !identifier(p.operation) ||
      !identifier(p.layer) ||
      !identifier(p.id) ||
      policies.has(p.operation) ||
      !Array.isArray(p.retryOn)
    )
      return invalid();
    entries += p.retryOn.length;
    if (entries > LIMIT) return invalid();
    for (const error of p.retryOn) if (!identifier(error)) return invalid();
    policies.set(p.operation, {
      id: p.id,
      layer: p.layer,
      retryOn: new Set(p.retryOn),
      source: coordinates(snapshot, p.source),
    });
  }

  const leaves = new Map<string, Leaf>();
  for (const leaf of snapshot.leaves) {
    if (
      !record(leaf) ||
      !identifier(leaf.operation) ||
      !identifier(leaf.layer) ||
      !identifier(leaf.error) ||
      !policies.has(leaf.operation)
    )
      return invalid();
    const node = key(leaf.operation, leaf.layer, leaf.error);
    if (leaves.has(node)) return invalid();
    leaves.set(node, leaf);
  }

  const mappings = new Map<string, Mapping | null>();
  for (const t of snapshot.translations) {
    if (
      !record(t) ||
      !identifier(t.operation) ||
      !identifier(t.fromLayer) ||
      !identifier(t.fromError) ||
      !identifier(t.toLayer) ||
      !identifier(t.toError) ||
      typeof t.unconditional !== 'boolean'
    )
      return invalid();
    const source = coordinates(snapshot, t.source);
    const target = key(t.operation, t.toLayer, t.toError);
    observe(
      mappings,
      key(t.operation, t.fromLayer, t.fromError),
      source && t.unconditional ? { target, source } : null,
      (a, b) => a.target === b.target,
    );
  }

  const classes = new Map<string, Exposed | null>();
  for (const c of snapshot.classifications) {
    if (
      !record(c) ||
      !identifier(c.operation) ||
      !identifier(c.layer) ||
      !identifier(c.error) ||
      !['retryable', 'terminal', 'unknown'].includes(c.kind)
    )
      return invalid();
    const source = coordinates(snapshot, c.source);
    if (c.layer !== policies.get(c.operation)?.layer) continue;
    observe(
      classes,
      key(c.operation, c.layer, c.error),
      source && c.kind !== 'unknown' ? { error: c.error, kind: c.kind, source } : null,
      (a, b) => a.kind === b.kind,
    );
  }
  return { policies, leaves, mappings, classes };
}

// Each step visits a distinct mapping or terminates. Keep the visited set local to
// the leaf so converging paths share neither cycle state nor change attribution.
function trace(
  index: ReturnType<typeof indexSnapshot>,
  start: string,
): Unresolved | { path: Mapping[]; exposed: Exposed } {
  const path: Mapping[] = [];
  const seen = new Set<string>();
  let node = start;
  while (true) {
    if (seen.has(node)) return 'cyclic-mapping';
    const edge = index.mappings.get(node);
    if (edge === null) return 'inconclusive';
    if (!edge) {
      const exposed = index.classes.get(node);
      return exposed ? { path, exposed } : 'inconclusive';
    }
    seen.add(node);
    path.push(edge);
    node = edge.target;
  }
}

function samePolicy(a: Policy, b: Policy) {
  if (a.id !== b.id || a.layer !== b.layer || a.retryOn.size !== b.retryOn.size) return false;
  for (const error of a.retryOn) if (!b.retryOn.has(error)) return false;
  return true;
}

/** Compare only shared leaf identities under unchanged, caller-bound retry lists. */
export function compareRetryClassificationWrapperLoss(input: {
  readonly before: RetryWrapperSnapshot;
  readonly after: RetryWrapperSnapshot;
}) {
  if (!record(input)) return invalid();
  const before = indexSnapshot(input.before);
  const after = indexSnapshot(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision
  )
    return invalid();

  const diagnostics: RetryWrapperLossDiagnostic[] = [];
  for (const node of [...before.leaves.keys()].sort()) {
    if (!after.leaves.has(node)) continue;
    const { operation, layer, error } = before.leaves.get(node)!;
    const base = before.policies.get(operation)!;
    const head = after.policies.get(operation)!;
    if (!samePolicy(base, head)) continue;
    const identity = {
      operation,
      policyId: head.id,
      leafLayer: layer,
      leafError: error,
      evidenceLevel: 'static_tool' as const,
    };
    const old = trace(before, node);
    const current = trace(after, node);
    if (typeof old === 'string' || typeof current === 'string' || !base.source || !head.source) {
      const code =
        old === 'cyclic-mapping' || current === 'cyclic-mapping'
          ? 'cyclic-mapping'
          : 'inconclusive';
      diagnostics.push({ ...identity, code });
      continue;
    }
    if (
      old.exposed.kind !== 'retryable' ||
      current.exposed.kind !== 'terminal' ||
      !base.retryOn.has(old.exposed.error) ||
      head.retryOn.has(current.exposed.error)
    )
      continue;

    // Equal targets imply an equal prefix from this leaf. For a removed suffix
    // only the base revision can locate the first missing translation.
    const changed =
      current.path.find((edge, i) => edge.target !== old.path[i]?.target) ??
      old.path[current.path.length];
    if (changed)
      diagnostics.push({
        ...identity,
        code: 'retry-lost-after-wrapping',
        before: old.exposed,
        after: current.exposed,
        firstChangedMapping: changed.source,
      });
  }
  return {
    validatorVersion: RETRY_CLASSIFICATION_WRAPPER_LOSS_VERSION,
    evidenceLevel: 'static_tool' as const,
    diagnostics,
  };
}
