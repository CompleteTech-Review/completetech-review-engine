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

function snapshotBinding(value: unknown): DependencyReviewBinding | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const repo = candidate.repository;
  const baseSha = candidate.baseSha;
  const headSha = candidate.headSha;
  if (
    !validText(repo, REPOSITORY_LIMIT) ||
    !repository.test(repo) ||
    typeof baseSha !== 'string' ||
    !sha.test(baseSha) ||
    typeof headSha !== 'string' ||
    !sha.test(headSha)
  )
    return null;
  return { repository: repo, baseSha, headSha };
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
  const trustedBinding = snapshotBinding(trusted);
  if (!trustedBinding || !input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid dependency review input');

  const envelopeBinding = snapshotBinding(input.binding);
  const complete = input.complete;
  const rawChanges = input.changes;
  if (
    !envelopeBinding ||
    !sameBinding(trustedBinding, envelopeBinding) ||
    typeof complete !== 'boolean' ||
    !Array.isArray(rawChanges) ||
    rawChanges.length > RECORD_LIMIT
  )
    throw new Error('invalid dependency review input');

  const byIdentity = new Map<string, Omit<DependencyReviewChange, keyof DependencyReviewBinding>>();
  for (let index = 0; index < rawChanges.length; index += 1) {
    const change = rawChanges[index] as unknown;
    if (!change || typeof change !== 'object' || Array.isArray(change))
      throw new Error('invalid dependency review input');

    const candidate = change as Record<string, unknown>;
    const repo = candidate.repository;
    const baseSha = candidate.baseSha;
    const headSha = candidate.headSha;
    const packageName = candidate.packageName;
    const ecosystem = candidate.ecosystem;
    const manifest = candidate.manifest;
    const action = candidate.action;
    const version = candidate.version;
    const source = candidate.source;

    if (
      repo !== trustedBinding.repository ||
      baseSha !== trustedBinding.baseSha ||
      headSha !== trustedBinding.headSha ||
      !validText(packageName, PACKAGE_LIMIT) ||
      !packageNameToken.test(packageName) ||
      !validText(ecosystem, 64) ||
      !/^[A-Za-z][A-Za-z0-9._+-]*$/u.test(ecosystem) ||
      !validManifest(manifest) ||
      (action !== 'added' && action !== 'removed') ||
      !validText(version, VERSION_LIMIT) ||
      !token.test(version) ||
      !validText(source, SOURCE_LIMIT) ||
      !token.test(source)
    )
      throw new Error('invalid dependency review input');

    const normalized = {
      packageName,
      ecosystem,
      manifest,
      action,
      version,
      source,
    } as const;
    const identity = JSON.stringify([ecosystem, packageName, manifest, action]);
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
    binding: Object.freeze({
      repository: trustedBinding.repository,
      baseSha: trustedBinding.baseSha,
      headSha: trustedBinding.headSha,
    }),
    complete,
    changes: Object.freeze(changes.map((change) => Object.freeze(change))),
  });
}
