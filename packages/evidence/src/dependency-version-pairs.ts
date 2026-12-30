import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  type DependencyReviewBinding,
  type NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';

/** Pairs caller-verified normalized dependency delta rows into explicit opaque version observations. */
export const DEPENDENCY_VERSION_PAIRS_VERSION = '1.0.0';

const RECORD_LIMIT = 10_000;
const REPOSITORY_LIMIT = 256;
const PACKAGE_LIMIT = 512;
const ECOSYSTEM_LIMIT = 64;
const MANIFEST_LIMIT = 1024;
const VERSION_LIMIT = 256;
const SOURCE_LIMIT = 512;

export type DependencyVersionObservationKind = 'changed' | 'unchanged' | 'added' | 'removed';

export interface DependencyVersionObservation {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  readonly source: string;
  readonly kind: DependencyVersionObservationKind;
  readonly fromVersion: string | null;
  readonly toVersion: string | null;
}

export interface DependencyVersionPairsResult {
  readonly validatorVersion: typeof DEPENDENCY_VERSION_PAIRS_VERSION;
  readonly deltaValidatorVersion: typeof DEPENDENCY_REVIEW_DELTA_VERSION;
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly status: 'complete' | 'incomplete';
  readonly observations: readonly DependencyVersionObservation[];
}

interface ValidatedDeltaRow {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  readonly action: 'added' | 'removed';
  readonly version: string;
  readonly source: string;
}

interface PairSlot {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly manifest: string;
  readonly source: string;
  removedVersion: string | null;
  addedVersion: string | null;
}

const sha = /^[a-f0-9]{40}$/u;
const repository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const ecosystemToken = /^[A-Za-z][A-Za-z0-9._+-]*$/u;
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

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Pair added and removed rows from a normalized dependency review delta within one verified
 * repository, base commit and head commit. Matches ecosystem, package, manifest and source exactly,
 * compares version strings opaquely, preserves unpaired rows and refuses to infer transitions from
 * incomplete inventories.
 */
export function pairDependencyVersions(
  trusted: DependencyReviewBinding,
  delta: NormalizedDependencyReviewDelta,
): DependencyVersionPairsResult {
  if (
    !validBinding(trusted) ||
    !delta ||
    typeof delta !== 'object' ||
    Array.isArray(delta) ||
    delta.validatorVersion !== DEPENDENCY_REVIEW_DELTA_VERSION ||
    !validBinding(delta.binding) ||
    !sameBinding(trusted, delta.binding) ||
    typeof delta.complete !== 'boolean' ||
    !Array.isArray(delta.changes) ||
    delta.changes.length > RECORD_LIMIT
  ) {
    throw new Error('invalid dependency version pairs input');
  }

  const byActionIdentity = new Map<string, ValidatedDeltaRow>();
  for (const raw of delta.changes) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('invalid dependency version pairs input');
    }
    const candidate = raw as Partial<ValidatedDeltaRow>;
    if (
      !validText(candidate.packageName, PACKAGE_LIMIT) ||
      !packageNameToken.test(candidate.packageName) ||
      !validText(candidate.ecosystem, ECOSYSTEM_LIMIT) ||
      !ecosystemToken.test(candidate.ecosystem) ||
      !validManifest(candidate.manifest) ||
      (candidate.action !== 'added' && candidate.action !== 'removed') ||
      !validText(candidate.version, VERSION_LIMIT) ||
      !token.test(candidate.version) ||
      !validText(candidate.source, SOURCE_LIMIT) ||
      !token.test(candidate.source)
    ) {
      throw new Error('invalid dependency version pairs input');
    }

    const row: ValidatedDeltaRow = {
      ecosystem: candidate.ecosystem,
      packageName: candidate.packageName,
      manifest: candidate.manifest,
      action: candidate.action,
      version: candidate.version,
      source: candidate.source,
    };
    const actionKey = JSON.stringify([row.ecosystem, row.packageName, row.manifest, row.action]);
    const prior = byActionIdentity.get(actionKey);
    if (prior && (prior.version !== row.version || prior.source !== row.source)) {
      throw new Error('invalid dependency version pairs input');
    }
    byActionIdentity.set(actionKey, row);
  }

  const frozenBinding = Object.freeze({
    repository: trusted.repository,
    baseSha: trusted.baseSha,
    headSha: trusted.headSha,
  });

  if (!delta.complete) {
    return Object.freeze({
      validatorVersion: DEPENDENCY_VERSION_PAIRS_VERSION,
      deltaValidatorVersion: DEPENDENCY_REVIEW_DELTA_VERSION,
      binding: frozenBinding,
      complete: false,
      status: 'incomplete',
      observations: Object.freeze([]),
    });
  }

  const slots = new Map<string, PairSlot>();
  for (const row of byActionIdentity.values()) {
    const pairKey = JSON.stringify([row.ecosystem, row.packageName, row.manifest, row.source]);
    let slot = slots.get(pairKey);
    if (!slot) {
      slot = {
        ecosystem: row.ecosystem,
        packageName: row.packageName,
        manifest: row.manifest,
        source: row.source,
        removedVersion: null,
        addedVersion: null,
      };
      slots.set(pairKey, slot);
    }
    if (row.action === 'removed') {
      slot.removedVersion = row.version;
    } else {
      slot.addedVersion = row.version;
    }
  }

  const observations: DependencyVersionObservation[] = [];
  for (const slot of slots.values()) {
    let kind: DependencyVersionObservationKind;
    if (slot.removedVersion !== null && slot.addedVersion !== null) {
      kind = slot.removedVersion === slot.addedVersion ? 'unchanged' : 'changed';
    } else if (slot.addedVersion !== null) {
      kind = 'added';
    } else {
      kind = 'removed';
    }
    observations.push(
      Object.freeze({
        ecosystem: slot.ecosystem,
        packageName: slot.packageName,
        manifest: slot.manifest,
        source: slot.source,
        kind,
        fromVersion: slot.removedVersion,
        toVersion: slot.addedVersion,
      }),
    );
  }

  observations.sort((left, right) =>
    compareStrings(
      JSON.stringify([
        left.ecosystem,
        left.packageName,
        left.manifest,
        left.source,
        left.kind,
        left.fromVersion ?? '',
        left.toVersion ?? '',
      ]),
      JSON.stringify([
        right.ecosystem,
        right.packageName,
        right.manifest,
        right.source,
        right.kind,
        right.fromVersion ?? '',
        right.toVersion ?? '',
      ]),
    ),
  );

  return Object.freeze({
    validatorVersion: DEPENDENCY_VERSION_PAIRS_VERSION,
    deltaValidatorVersion: DEPENDENCY_REVIEW_DELTA_VERSION,
    binding: frozenBinding,
    complete: true,
    status: 'complete',
    observations: Object.freeze(observations),
  });
}
