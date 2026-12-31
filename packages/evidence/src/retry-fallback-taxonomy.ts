import {
  validateRetryPolicies,
  type ErrorClassification,
  type RetryPolicyRecord,
  type RetrySource,
} from './retry-policy-validation.js';

export const RETRY_FALLBACK_TAXONOMY_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetryFallbackPolicy extends RetryPolicyRecord {
  readonly id: string;
}
export interface RetryPolicyRule {
  readonly error: string;
  readonly policyId: string;
  readonly source?: RetrySource;
}
export interface RetryFallbackSnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: true;
  readonly policies: readonly RetryFallbackPolicy[];
  readonly classifications: readonly ErrorClassification[];
  /** Exact keyed selections take precedence over fallbackRules, including exclusions. */
  readonly exactRules: readonly RetryPolicyRule[];
  /** Keyed selections used only when no exact rule exists. */
  readonly fallbackRules: readonly RetryPolicyRule[];
}
export interface RetryFallbackDiagnostic {
  readonly code: 'newly-retried-terminal' | 'inconclusive';
  readonly error: string;
  readonly policyId?: string;
  readonly sources: readonly RetrySource[];
  readonly evidenceLevel: 'static_tool';
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
const coords = (source: RetrySource): RetrySource => ({
  repository: source.repository,
  revision: source.revision,
  path: source.path,
  line: source.line,
});
const presentSources = (sources: readonly (RetrySource | undefined)[]) =>
  sources.filter((source): source is RetrySource => source !== undefined).map(coords);

function validateSnapshot(value: unknown): RetryFallbackSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const s = value as RetryFallbackSnapshot;
  if (
    !identifier(s.repository) ||
    !identifier(s.revision) ||
    s.complete !== true ||
    !Array.isArray(s.policies) ||
    s.policies.length > LIMIT ||
    !Array.isArray(s.classifications) ||
    s.classifications.length > LIMIT ||
    !Array.isArray(s.exactRules) ||
    s.exactRules.length > LIMIT ||
    !Array.isArray(s.fallbackRules) ||
    s.fallbackRules.length > LIMIT
  )
    return invalid();
  const policies = new Map<string, RetryFallbackPolicy>();
  for (const p of s.policies) {
    if (
      !p ||
      typeof p !== 'object' ||
      Array.isArray(p) ||
      !identifier(p.id) ||
      !Array.isArray(p.retryOn) ||
      policies.has(p.id)
    )
      return invalid();
    policies.set(p.id, p);
  }
  for (const rule of [...s.exactRules, ...s.fallbackRules]) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      !identifier(rule.error) ||
      !identifier(rule.policyId) ||
      (rule.source !== undefined &&
        (!rule.source ||
          rule.source.repository !== s.repository ||
          rule.source.revision !== s.revision))
    )
      return invalid();
  }
  for (const record of [...s.policies, ...s.classifications]) {
    if (
      record.source &&
      (record.source.repository !== s.repository || record.source.revision !== s.revision)
    )
      return invalid();
  }
  validateRetryPolicies({ policies: s.policies, classifications: s.classifications });
  return s;
}

function effective(s: RetryFallbackSnapshot, error: string) {
  const exact = s.exactRules.filter((r) => r.error === error);
  const chosen = exact.length ? exact : s.fallbackRules.filter((r) => r.error === error);
  const rules = exact.length ? s.exactRules : s.fallbackRules;
  if (chosen.length !== 1 || !chosen[0]?.source)
    return {
      status: 'inconclusive' as const,
      sources: chosen.flatMap((r) => (r.source ? [r.source] : [])),
    };
  const rule = chosen[0];
  const policyMatches = s.policies.filter((p) => p.id === rule.policyId);
  if (policyMatches.length !== 1 || !policyMatches[0]?.source)
    return { status: 'inconclusive' as const, sources: [rule.source] };
  const classifications = s.classifications.filter((c) => c.error === error);
  if (
    !classifications.length ||
    classifications.some((c) => !c.source || c.kind === 'unknown') ||
    new Set(classifications.map((c) => c.kind)).size !== 1
  )
    return { status: 'inconclusive' as const, sources: [rule.source, policyMatches[0].source] };
  const policy = policyMatches[0];
  return {
    status: classifications[0]!.kind,
    retries:
      policy.retryOn?.includes(error) === true &&
      policy.maxAttempts !== undefined &&
      policy.maxAttempts !== null &&
      Number.isSafeInteger(policy.maxAttempts) &&
      policy.maxAttempts > 1,
    policyId: policy.id,
    sources: [
      rule.source,
      policy.source,
      ...classifications.flatMap((c) => (c.source ? [c.source] : [])),
    ],
    hasDuplicate: rules.filter((r) => r.error === error).length !== 1,
  };
}

/** Compares explicit keyed policy selection and fallback behavior in complete snapshots. */
export function diffRetryFallbackTaxonomy(input: {
  readonly before: RetryFallbackSnapshot;
  readonly after: RetryFallbackSnapshot;
}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);
  if (before.repository !== after.repository || before.revision === after.revision)
    return invalid();
  const errors = [
    ...new Set([...before.classifications, ...after.classifications].map((c) => c.error)),
  ].sort();
  const diagnostics: RetryFallbackDiagnostic[] = [];
  for (const error of errors) {
    const old = effective(before, error);
    const next = effective(after, error);
    if (
      old.status === 'inconclusive' ||
      next.status === 'inconclusive' ||
      next.status !== 'terminal'
    ) {
      if (old.status === 'inconclusive' || next.status === 'inconclusive')
        diagnostics.push({
          code: 'inconclusive',
          error,
          sources: presentSources([...old.sources, ...next.sources]),
          evidenceLevel: 'static_tool',
        });
      continue;
    }
    if (next.retries && !old.retries)
      diagnostics.push({
        code: 'newly-retried-terminal',
        error,
        policyId: next.policyId,
        sources: presentSources(next.sources),
        evidenceLevel: 'static_tool',
      });
  }
  return { validatorVersion: RETRY_FALLBACK_TAXONOMY_VERSION, diagnostics };
}
