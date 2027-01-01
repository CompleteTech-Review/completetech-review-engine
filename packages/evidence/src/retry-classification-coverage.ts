import {
  type ErrorClassification,
  type RetryPolicyRecord,
  type RetrySource,
} from './retry-policy-validation.js';

export const RETRY_CLASSIFICATION_COVERAGE_VERSION = '1.0.0';
const RECORD_LIMIT = 1000;
const REFERENCE_LIMIT = 1000;

export interface RetryTaxonomySnapshot {
  readonly repository: string;
  readonly revision: string;
  /** True only when the caller has supplied the complete taxonomy for this snapshot. */
  readonly complete: boolean;
}

export type RetryClassificationCoverageStatus =
  | 'classified-retryable'
  | 'classified-terminal'
  | 'missing-taxonomy-entry'
  | 'incomplete-evidence'
  | 'unknown-classification'
  | 'contradictory-classifications';

export interface RetryClassificationCoverageObservation {
  readonly repository?: string;
  readonly revision?: string;
  readonly error: string;
  readonly policySource?: RetrySource;
  readonly status: RetryClassificationCoverageStatus;
  readonly classificationSources: readonly RetrySource[];
}

/** Compare normalized references and taxonomy declarations; never inspects application code. */
export function reportRetryClassificationCoverage(input: {
  readonly policies: readonly RetryPolicyRecord[];
  readonly classifications: readonly ErrorClassification[];
  readonly taxonomies: readonly RetryTaxonomySnapshot[];
}): {
  readonly version: typeof RETRY_CLASSIFICATION_COVERAGE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly observations: readonly RetryClassificationCoverageObservation[];
} {
  const invalid = () => new Error('invalid retry classification coverage input');
  const identifier = (value: unknown): value is string =>
    typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
  const sourceOk = (value: unknown): value is RetrySource => {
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
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.policies) ||
    !Array.isArray(input.classifications) ||
    !Array.isArray(input.taxonomies) ||
    input.policies.length > RECORD_LIMIT ||
    input.classifications.length > RECORD_LIMIT ||
    input.taxonomies.length > RECORD_LIMIT
  )
    throw invalid();

  const identity = (repository: string, revision: string) => `${repository}\0${revision}`;
  const taxonomyByIdentity = new Map<string, boolean>();
  for (const taxonomy of input.taxonomies) {
    if (
      !taxonomy ||
      typeof taxonomy !== 'object' ||
      Array.isArray(taxonomy) ||
      !identifier(taxonomy.repository) ||
      !identifier(taxonomy.revision) ||
      typeof taxonomy.complete !== 'boolean'
    )
      throw invalid();
    const key = identity(taxonomy.repository, taxonomy.revision);
    if (taxonomyByIdentity.has(key)) throw invalid();
    taxonomyByIdentity.set(key, taxonomy.complete);
  }

  for (const classification of input.classifications) {
    if (
      !classification ||
      typeof classification !== 'object' ||
      Array.isArray(classification) ||
      !identifier(classification.error) ||
      !['retryable', 'terminal', 'unknown'].includes(classification.kind) ||
      (classification.source !== undefined && !sourceOk(classification.source))
    )
      throw invalid();
  }
  let referenceCount = 0;
  for (const policy of input.policies) {
    if (
      !policy ||
      typeof policy !== 'object' ||
      Array.isArray(policy) ||
      (policy.source !== undefined && !sourceOk(policy.source)) ||
      (policy.retryOn !== undefined &&
        (!Array.isArray(policy.retryOn) || policy.retryOn.length > REFERENCE_LIMIT))
    )
      throw invalid();
    if (policy.retryOn !== undefined)
      for (const error of policy.retryOn) {
        if (!identifier(error) || ++referenceCount > REFERENCE_LIMIT) throw invalid();
      }
  }

  const sourceKey = (source?: RetrySource) =>
    source ? `${source.repository}\0${source.revision}\0${source.path}\0${source.line}` : '';
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const observations: RetryClassificationCoverageObservation[] = [];
  for (const policy of input.policies) {
    if (!policy.retryOn) continue;
    for (const error of policy.retryOn) {
      const source = policy.source;
      const repository = source?.repository;
      const revision = source?.revision;
      const taxonomyComplete =
        repository && revision ? taxonomyByIdentity.get(identity(repository, revision)) : undefined;
      const matches =
        repository && revision
          ? input.classifications.filter(
              (entry) =>
                entry.source?.repository === repository &&
                entry.source.revision === revision &&
                entry.error === error,
            )
          : [];
      const unboundMatch = input.classifications.some(
        (entry) => entry.error === error && entry.source === undefined,
      );
      const kinds = new Set(matches.map((entry) => entry.kind));
      let status: RetryClassificationCoverageStatus;
      if (!source || taxonomyComplete !== true || unboundMatch) status = 'incomplete-evidence';
      else if (kinds.has('retryable') && kinds.has('terminal'))
        status = 'contradictory-classifications';
      else if (kinds.has('unknown')) status = 'unknown-classification';
      else if (kinds.has('retryable')) status = 'classified-retryable';
      else if (kinds.has('terminal')) status = 'classified-terminal';
      else status = 'missing-taxonomy-entry';
      const classificationSources = matches
        .flatMap((entry) => (entry.source ? [{ ...entry.source }] : []))
        .sort((a, b) => compare(sourceKey(a), sourceKey(b)));
      observations.push({
        ...(repository ? { repository } : {}),
        ...(revision ? { revision } : {}),
        error,
        ...(source ? { policySource: { ...source } } : {}),
        status,
        classificationSources,
      });
    }
  }
  observations.sort(
    (a, b) =>
      compare(a.repository ?? '', b.repository ?? '') ||
      compare(a.revision ?? '', b.revision ?? '') ||
      compare(sourceKey(a.policySource), sourceKey(b.policySource)) ||
      compare(a.error, b.error) ||
      compare(a.status, b.status),
  );
  return {
    version: RETRY_CLASSIFICATION_COVERAGE_VERSION,
    evidenceLevel: 'static_tool',
    observations,
  };
}
