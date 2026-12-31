import {
  validateRetryPolicies,
  type ErrorClassification,
  type RetryPolicyRecord,
  type RetrySource,
} from './retry-policy-validation.js';

/** Compares caller-normalized explicit error alias chains across two revisions. */
export const RETRY_TAXONOMY_ALIAS_DRIFT_VERSION = '1.0.0';
const LIMIT = 1000;
const MAX_ALIAS_HOPS = 64;

export interface RetryTaxonomyAliasPolicy extends RetryPolicyRecord {
  readonly id: string;
}
export interface RetryTaxonomyAlias {
  readonly operation: string;
  readonly error: string;
  readonly target: string;
  readonly source?: RetrySource;
}
export interface RetryTaxonomyAliasSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly policies: readonly RetryTaxonomyAliasPolicy[];
  readonly classifications: readonly ErrorClassification[];
  readonly aliases: readonly RetryTaxonomyAlias[];
}
export type RetryTaxonomyAliasDriftDiagnostic = {
  readonly code: 'terminal-to-retryable-alias-drift' | 'inconclusive';
  readonly operation: string;
  readonly error: string;
  readonly beforeCanonical?: string;
  readonly afterCanonical?: string;
  readonly sources: readonly RetrySource[];
  readonly evidenceLevel: 'static_tool';
};

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const validAliasSource = (value: unknown): value is RetrySource => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetrySource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
};
const sourceCoordinates = ({ repository, revision, path, line }: RetrySource): RetrySource => ({
  repository,
  revision,
  path,
  line,
});

function validateSnapshot(value: unknown): RetryTaxonomyAliasSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const snapshot = value as RetryTaxonomyAliasSnapshot;
  if (
    !identifier(snapshot.repository) ||
    !identifier(snapshot.revision) ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.policies) ||
    snapshot.policies.length > LIMIT ||
    !Array.isArray(snapshot.classifications) ||
    snapshot.classifications.length > LIMIT ||
    !Array.isArray(snapshot.aliases) ||
    snapshot.aliases.length > LIMIT
  )
    return invalid();
  const ids = new Set<string>();
  for (const policy of snapshot.policies) {
    if (
      !policy ||
      typeof policy !== 'object' ||
      Array.isArray(policy) ||
      !identifier(policy.id) ||
      !Array.isArray(policy.retryOn) ||
      ids.has(policy.id)
    )
      return invalid();
    ids.add(policy.id);
    if (
      policy.source &&
      (policy.source.repository !== snapshot.repository ||
        policy.source.revision !== snapshot.revision)
    )
      return invalid();
  }
  for (const item of [...snapshot.classifications, ...snapshot.aliases]) {
    if (
      item?.source &&
      (item.source.repository !== snapshot.repository || item.source.revision !== snapshot.revision)
    )
      return invalid();
  }
  for (const alias of snapshot.aliases) {
    if (
      !alias ||
      typeof alias !== 'object' ||
      Array.isArray(alias) ||
      !identifier(alias.operation) ||
      !identifier(alias.error) ||
      !identifier(alias.target) ||
      (alias.source !== undefined && !validAliasSource(alias.source))
    )
      return invalid();
  }
  validateRetryPolicies({ policies: snapshot.policies, classifications: snapshot.classifications });
  return snapshot;
}

type Resolution =
  | { kind: 'resolved'; canonical: string; classification: ErrorClassification }
  | { kind: 'inconclusive' };
function canonicalKind(snapshot: RetryTaxonomyAliasSnapshot, error: string): string | undefined {
  const entries = snapshot.classifications.filter((item) => item.error === error);
  if (
    !entries.length ||
    entries.some((item) => !item.source || item.kind === 'unknown') ||
    new Set(entries.map((item) => item.kind)).size !== 1
  )
    return undefined;
  return entries[0]!.kind;
}

function resolve(
  snapshot: RetryTaxonomyAliasSnapshot,
  operation: string,
  original: string,
): Resolution {
  const edges = new Map<string, Set<string>>();
  for (const item of snapshot.aliases)
    if (item.operation === operation) {
      const targets = edges.get(item.error) ?? new Set<string>();
      targets.add(item.target);
      edges.set(item.error, targets);
    }
  let current = original;
  const visited = new Set<string>();
  for (let hops = 0; hops <= MAX_ALIAS_HOPS; hops++) {
    if (visited.has(current)) return { kind: 'inconclusive' };
    visited.add(current);
    const targets = edges.get(current);
    if (!targets) {
      const matches = snapshot.classifications.filter((item) => item.error === current);
      if (
        !matches.length ||
        matches.some((item) => !item.source || item.kind === 'unknown') ||
        new Set(matches.map((item) => item.kind)).size !== 1
      )
        return { kind: 'inconclusive' };
      return { kind: 'resolved', canonical: current, classification: matches[0]! };
    }
    if (targets.size !== 1) return { kind: 'inconclusive' };
    current = [...targets][0]!;
  }
  return { kind: 'inconclusive' };
}

function policyUnchanged(
  before: RetryTaxonomyAliasPolicy | undefined,
  after: RetryTaxonomyAliasPolicy,
): boolean {
  if (
    !before ||
    before.maxAttempts !== after.maxAttempts ||
    before.retryOn === undefined ||
    after.retryOn === undefined
  )
    return false;
  const oldRetries = [...new Set(before.retryOn)].sort();
  const newRetries = [...new Set(after.retryOn)].sort();
  return (
    JSON.stringify(oldRetries) === JSON.stringify(newRetries) &&
    JSON.stringify(before.backoff ?? null) === JSON.stringify(after.backoff ?? null)
  );
}

/** Caller must authenticate completeness and bind every record to its stated revision. */
export function diffRetryTaxonomyAliasDrift(input: {
  readonly before: RetryTaxonomyAliasSnapshot;
  readonly after: RetryTaxonomyAliasSnapshot;
}): {
  readonly validatorVersion: typeof RETRY_TAXONOMY_ALIAS_DRIFT_VERSION;
  readonly diagnostics: readonly RetryTaxonomyAliasDriftDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  if (before.repository !== after.repository || before.revision === after.revision)
    return invalid();
  const oldPolicies = new Map(before.policies.map((policy) => [policy.id, policy]));
  const headPolicies = new Map(after.policies.map((policy) => [policy.id, policy]));
  const keyFor = (operation: string, error: string) => JSON.stringify([operation, error]);
  const beforeKeys = new Set(before.aliases.map((a) => keyFor(a.operation, a.error)));
  const changedKeys = new Set(after.aliases.map((a) => keyFor(a.operation, a.error)));
  const diagnostics: RetryTaxonomyAliasDriftDiagnostic[] = [];
  for (const key of [...changedKeys].filter((candidate) => beforeKeys.has(candidate)).sort()) {
    const [operation, error] = JSON.parse(key) as [string, string];
    if (!headPolicies.has(operation)) continue;
    const previous = resolve(before, operation, error);
    const current = resolve(after, operation, error);
    if (previous.kind === 'inconclusive' || current.kind === 'inconclusive') {
      const mapping = after.aliases
        .filter((item) => item.operation === operation && item.error === error && item.source)
        .sort(
          (a, b) => a.source!.path.localeCompare(b.source!.path) || a.source!.line - b.source!.line,
        )[0];
      if (mapping?.source)
        diagnostics.push({
          code: 'inconclusive',
          operation,
          error,
          sources: [sourceCoordinates(mapping.source)],
          evidenceLevel: 'static_tool',
        });
      continue;
    }
    if (
      previous.kind !== 'resolved' ||
      current.kind !== 'resolved' ||
      previous.classification.kind !== 'terminal' ||
      current.classification.kind !== 'retryable'
    )
      continue;
    if (
      canonicalKind(before, previous.canonical) !== previous.classification.kind ||
      canonicalKind(after, previous.canonical) !== previous.classification.kind ||
      canonicalKind(before, current.canonical) !== current.classification.kind ||
      canonicalKind(after, current.canonical) !== current.classification.kind
    ) {
      const mapping = after.aliases
        .filter((item) => item.operation === operation && item.error === error && item.source)
        .sort(
          (a, b) => a.source!.path.localeCompare(b.source!.path) || a.source!.line - b.source!.line,
        )[0];
      diagnostics.push({
        code: 'inconclusive',
        operation,
        error,
        sources: mapping?.source ? [sourceCoordinates(mapping.source)] : [],
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const policy = headPolicies.get(operation)!;
    if (
      !policyUnchanged(oldPolicies.get(operation), policy) ||
      (policy.maxAttempts ?? 0) <= 1 ||
      !policy.retryOn!.includes(current.canonical)
    )
      continue;
    const mappings = after.aliases
      .filter((item) => item.operation === operation && item.error === error && item.source)
      .sort(
        (a, b) => a.source!.path.localeCompare(b.source!.path) || a.source!.line - b.source!.line,
      );
    const mapping = mappings[0];
    if (!mapping?.source || !previous.classification.source) {
      diagnostics.push({
        code: 'inconclusive',
        operation,
        error,
        sources: [],
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    diagnostics.push({
      code: 'terminal-to-retryable-alias-drift',
      operation,
      error,
      beforeCanonical: previous.canonical,
      afterCanonical: current.canonical,
      sources: [
        sourceCoordinates(mapping.source),
        sourceCoordinates(previous.classification.source),
      ],
      evidenceLevel: 'static_tool',
    });
  }
  return { validatorVersion: RETRY_TAXONOMY_ALIAS_DRIFT_VERSION, diagnostics };
}
