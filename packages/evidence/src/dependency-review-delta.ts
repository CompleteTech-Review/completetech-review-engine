/** Normalizes caller-verified dependency changes; it does not parse a provider payload. */
export const DEPENDENCY_REVIEW_DELTA_VERSION = '1.0.0';

const RECORD_LIMIT = 10_000;
const REPOSITORY_LIMIT = 256;
const PACKAGE_LIMIT = 512;
const MANIFEST_LIMIT = 1024;
const VERSION_LIMIT = 256;
const SOURCE_LIMIT = 512;

export interface DependencyReviewBinding {
  readonly repository: string;
  readonly baseSha: string;
  readonly headSha: string;
}

export interface DependencyReviewChange extends DependencyReviewBinding {
  readonly packageName: string;
  readonly ecosystem: string;
  readonly manifest: string;
  readonly action: 'added' | 'removed';
  readonly version: string;
  readonly source: string;
}

export interface DependencyReviewInput {
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly changes: readonly DependencyReviewChange[];
}

export interface NormalizedDependencyReviewDelta {
  readonly validatorVersion: typeof DEPENDENCY_REVIEW_DELTA_VERSION;
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly changes: readonly Omit<DependencyReviewChange, keyof DependencyReviewBinding>[];
}

const sha = /^[a-f0-9]{40}$/u;
const repository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const token = /^[A-Za-z0-9][A-Za-z0-9._+:@/-]*$/u;
const packageNameToken = /^@?[A-Za-z0-9][A-Za-z0-9._+:@/-]*$/u;

function validText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value
  );
}

function validBinding(value: unknown): value is DependencyReviewBinding {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as DependencyReviewBinding;
  return (
    validText(candidate.repository, REPOSITORY_LIMIT) &&
    repository.test(candidate.repository) &&
    typeof candidate.baseSha === 'string' &&
    sha.test(candidate.baseSha) &&
    typeof candidate.headSha === 'string' &&
    sha.test(candidate.headSha)
  );
}

function sameBinding(left: DependencyReviewBinding, right: DependencyReviewBinding): boolean {
  return (
    left.repository === right.repository &&
    left.baseSha === right.baseSha &&
    left.headSha === right.headSha
  );
}

function validManifest(value: unknown): value is string {
  return (
    validText(value, MANIFEST_LIMIT) &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Bind and deterministically normalize decoded changes against the caller's trusted revisions. */
export function normalizeDependencyReviewDelta(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): NormalizedDependencyReviewDelta {
  if (
    !validBinding(trusted) ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !validBinding(input.binding) ||
    !sameBinding(trusted, input.binding) ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.changes) ||
    input.changes.length > RECORD_LIMIT
  )
    throw new Error('invalid dependency review input');

  const byIdentity = new Map<string, Omit<DependencyReviewChange, keyof DependencyReviewBinding>>();
  for (const change of input.changes) {
    if (
      !change ||
      typeof change !== 'object' ||
      Array.isArray(change) ||
      !sameBinding(trusted, change) ||
      !validText(change.packageName, PACKAGE_LIMIT) ||
      !packageNameToken.test(change.packageName) ||
      !validText(change.ecosystem, 64) ||
      !/^[A-Za-z][A-Za-z0-9._+-]*$/u.test(change.ecosystem) ||
      !validManifest(change.manifest) ||
      (change.action !== 'added' && change.action !== 'removed') ||
      !validText(change.version, VERSION_LIMIT) ||
      !token.test(change.version) ||
      !validText(change.source, SOURCE_LIMIT) ||
      !token.test(change.source)
    )
      throw new Error('invalid dependency review input');

    const normalized = {
      packageName: change.packageName,
      ecosystem: change.ecosystem,
      manifest: change.manifest,
      action: change.action,
      version: change.version,
      source: change.source,
    } as const;
    const identity = JSON.stringify([
      normalized.ecosystem,
      normalized.packageName,
      normalized.manifest,
      normalized.action,
    ]);
    const prior = byIdentity.get(identity);
    if (prior && JSON.stringify(prior) !== JSON.stringify(normalized))
      throw new Error('invalid dependency review input');
    byIdentity.set(identity, normalized);
  }

  const changes = [...byIdentity.values()].sort((a, b) => {
    const left = JSON.stringify([
      a.ecosystem,
      a.packageName,
      a.manifest,
      a.action,
      a.version,
      a.source,
    ]);
    const right = JSON.stringify([
      b.ecosystem,
      b.packageName,
      b.manifest,
      b.action,
      b.version,
      b.source,
    ]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return Object.freeze({
    validatorVersion: DEPENDENCY_REVIEW_DELTA_VERSION,
    binding: Object.freeze({ ...trusted }),
    complete: input.complete,
    changes: Object.freeze(changes.map((change) => Object.freeze(change))),
  });
}
