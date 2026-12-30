import {
  validateRetryPolicies,
  type ErrorClassification,
  type RetryPolicyRecord,
  type RetrySource,
} from './retry-policy-validation.js';

/** Compares two caller-bound complete retry-policy and error-taxonomy revisions. */
export const RETRY_TAXONOMY_DELTA_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryTaxonomyPolicy extends RetryPolicyRecord {
  readonly id: string;
}
export interface RetryTaxonomySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly policies: readonly RetryTaxonomyPolicy[];
  readonly classifications: readonly ErrorClassification[];
}
export type RetryTaxonomyDeltaDiagnostic = {
  readonly code: 'retry-list-changed' | 'reclassified-existing-error' | 'inconclusive';
  readonly policyId: string;
  readonly error: string;
  readonly sources: readonly RetrySource[];
  readonly evidenceLevel: 'static_tool';
};

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const sortedUnique = (values: readonly string[]) => [...new Set(values)].sort();
const sourceCoordinates = ({ repository, revision, path, line }: RetrySource): RetrySource => ({
  repository,
  revision,
  path,
  line,
});

function validateSnapshot(value: unknown): RetryTaxonomySnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const snapshot = value as RetryTaxonomySnapshot;
  if (
    !identifier(snapshot.repository) ||
    !identifier(snapshot.revision) ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.policies) ||
    snapshot.policies.length > LIMIT ||
    !Array.isArray(snapshot.classifications) ||
    snapshot.classifications.length > LIMIT
  )
    return invalid();
  const ids = new Set<string>();
  for (const policy of snapshot.policies) {
    if (!policy || typeof policy !== 'object' || Array.isArray(policy) || !identifier(policy.id))
      return invalid();
    if (!Array.isArray(policy.retryOn)) return invalid();
    if (ids.has(policy.id)) return invalid();
    ids.add(policy.id);
    if (
      policy.source &&
      (policy.source.repository !== snapshot.repository ||
        policy.source.revision !== snapshot.revision)
    )
      return invalid();
  }
  for (const classification of snapshot.classifications) {
    if (
      classification?.source &&
      (classification.source.repository !== snapshot.repository ||
        classification.source.revision !== snapshot.revision)
    )
      return invalid();
  }
  validateRetryPolicies({ policies: snapshot.policies, classifications: snapshot.classifications });
  return snapshot;
}

function classificationFor(snapshot: RetryTaxonomySnapshot, error: string) {
  const entries = snapshot.classifications.filter((item) => item.error === error);
  const sources = entries.flatMap((item) => (item.source ? [item.source] : []));
  if (
    !entries.length ||
    entries.some((item) => !item.source || item.kind === 'unknown') ||
    new Set(entries.map((item) => item.kind)).size !== 1
  )
    return { kind: 'inconclusive' as const, sources };
  return {
    kind: entries[0]!.kind,
    sources,
  };
}

/** Caller must authenticate completeness and bind each record to its stated revision. */
export function diffRetryTaxonomy(input: {
  readonly before: RetryTaxonomySnapshot;
  readonly after: RetryTaxonomySnapshot;
}): {
  readonly validatorVersion: typeof RETRY_TAXONOMY_DELTA_VERSION;
  readonly diagnostics: readonly RetryTaxonomyDeltaDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  if (before.repository !== after.repository || before.revision === after.revision)
    return invalid();
  const beforePolicies = new Map(before.policies.map((policy) => [policy.id, policy]));
  const diagnostics: RetryTaxonomyDeltaDiagnostic[] = [];
  const policies = [...after.policies].sort((a, b) => a.id.localeCompare(b.id));
  for (const headPolicy of policies) {
    const oldPolicy = beforePolicies.get(headPolicy.id);
    const oldEntries = new Set(oldPolicy?.retryOn ?? []);
    const headEntries = sortedUnique(headPolicy.retryOn ?? []);
    for (const error of headEntries) {
      const headClass = classificationFor(after, error);
      if (headClass.kind === 'retryable') continue;
      const sources = [
        ...(headPolicy.source ? [sourceCoordinates(headPolicy.source)] : []),
        ...headClass.sources.map(sourceCoordinates),
      ];
      const code =
        headClass.kind === 'inconclusive'
          ? 'inconclusive'
          : !oldEntries.has(error)
            ? 'retry-list-changed'
            : classificationFor(before, error).kind === 'retryable'
              ? 'reclassified-existing-error'
              : classificationFor(before, error).kind === 'terminal'
                ? undefined
                : 'inconclusive';
      const attributedCode =
        !headPolicy.source || !headClass.sources.length ? 'inconclusive' : code;
      if (attributedCode)
        diagnostics.push({
          code: attributedCode,
          policyId: headPolicy.id,
          error,
          sources,
          evidenceLevel: 'static_tool',
        });
    }
  }
  return { validatorVersion: RETRY_TAXONOMY_DELTA_VERSION, diagnostics };
}
