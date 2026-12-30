import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewChange,
  type NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';

/** Projects caller-verified dependency changes onto an independently supplied manifest inventory. */
export const DEPENDENCY_MANIFEST_COVERAGE_VERSION = '1.0.0';

const RECORD_LIMIT = 10_000;
const ECOSYSTEM = /^[A-Za-z][A-Za-z0-9._+-]*$/u;

export interface DependencyManifestInventoryEntry {
  readonly manifest: string;
  readonly ecosystem: string;
}

export interface DependencyManifestObservation extends DependencyReviewBinding {
  readonly manifest: string;
  readonly complete: boolean;
}

export interface DependencyManifestCoverageInput {
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly changes: readonly DependencyReviewChange[];
  readonly inventory: readonly DependencyManifestInventoryEntry[];
  readonly observations: readonly DependencyManifestObservation[];
}

export interface ProjectedDependencyManifest {
  readonly manifest: string;
  readonly ecosystem: string;
  readonly coverage: 'complete' | 'partial' | 'missing';
  readonly changeCount: number;
}

export interface DependencyManifestActionCount {
  readonly ecosystem: string;
  readonly action: 'added' | 'removed';
  readonly count: number;
}

export interface DependencyManifestCoverageProjection {
  readonly validatorVersion: typeof DEPENDENCY_MANIFEST_COVERAGE_VERSION;
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly manifests: readonly ProjectedDependencyManifest[];
  readonly counts: readonly DependencyManifestActionCount[];
}

function validInventoryEntry(value: unknown): value is DependencyManifestInventoryEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entry = value as DependencyManifestInventoryEntry;
  return (
    typeof entry.manifest === 'string' &&
    typeof entry.ecosystem === 'string' &&
    ECOSYSTEM.test(entry.ecosystem)
  );
}

function sameBinding(left: DependencyReviewBinding, right: DependencyReviewBinding): boolean {
  return (
    left.repository === right.repository &&
    left.baseSha === right.baseSha &&
    left.headSha === right.headSha
  );
}

/**
 * Projects a normalized delta onto an expected inventory supplied independently by the caller.
 * Observations state whether each manifest comparison completed for this exact repository/base/head.
 */
export function projectDependencyManifestCoverage(
  trusted: DependencyReviewBinding,
  input: DependencyManifestCoverageInput,
): DependencyManifestCoverageProjection {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.inventory) ||
    input.inventory.length > RECORD_LIMIT ||
    !Array.isArray(input.observations) ||
    input.observations.length > RECORD_LIMIT
  )
    throw new Error('invalid dependency manifest coverage input');

  let delta: NormalizedDependencyReviewDelta;
  try {
    delta = normalizeDependencyReviewDelta(trusted, {
      binding: input.binding,
      complete: input.complete,
      changes: input.changes,
    });
  } catch {
    throw new Error('invalid dependency manifest coverage input');
  }
  const inventory = new Map<string, DependencyManifestInventoryEntry>();
  for (const entry of input.inventory) {
    if (!validInventoryEntry(entry)) throw new Error('invalid dependency manifest coverage input');
    if (
      typeof entry.manifest !== 'string' ||
      entry.manifest.length === 0 ||
      entry.manifest.length > 1024 ||
      entry.manifest.trim() !== entry.manifest ||
      entry.manifest.startsWith('/') ||
      entry.manifest.includes('\\') ||
      entry.manifest.split('/').some((part) => part === '' || part === '.' || part === '..') ||
      inventory.has(entry.manifest)
    )
      throw new Error('invalid dependency manifest coverage input');
    inventory.set(entry.manifest, entry);
  }

  const observations = new Map<string, boolean>();
  for (const observation of input.observations) {
    if (
      !observation ||
      typeof observation !== 'object' ||
      Array.isArray(observation) ||
      !sameBinding(trusted, observation) ||
      typeof observation.manifest !== 'string' ||
      typeof observation.complete !== 'boolean' ||
      !inventory.has(observation.manifest) ||
      observations.has(observation.manifest)
    )
      throw new Error('invalid dependency manifest coverage input');
    observations.set(observation.manifest, observation.complete);
  }

  const manifestCounts = new Map<string, number>();
  const actionCounts = new Map<string, number>();
  for (const change of delta.changes) {
    const entry = inventory.get(change.manifest);
    if (!entry || !observations.has(change.manifest) || entry.ecosystem !== change.ecosystem)
      throw new Error('invalid dependency manifest coverage input');
    manifestCounts.set(change.manifest, (manifestCounts.get(change.manifest) ?? 0) + 1);
    const key = JSON.stringify([change.ecosystem, change.action]);
    actionCounts.set(key, (actionCounts.get(key) ?? 0) + 1);
  }

  const manifests = [...inventory.values()]
    .sort((a, b) => (a.manifest < b.manifest ? -1 : a.manifest > b.manifest ? 1 : 0))
    .map((entry) => {
      const complete = observations.get(entry.manifest);
      return Object.freeze({
        ...entry,
        coverage:
          complete === undefined
            ? ('missing' as const)
            : complete
              ? ('complete' as const)
              : ('partial' as const),
        changeCount: manifestCounts.get(entry.manifest) ?? 0,
      });
    });
  const counts = [...actionCounts.entries()]
    .map(([key, count]) => {
      const [ecosystem, action] = JSON.parse(key) as [string, 'added' | 'removed'];
      return Object.freeze({ ecosystem, action, count });
    })
    .sort((a, b) => {
      const left = `${a.ecosystem}\0${a.action}`;
      const right = `${b.ecosystem}\0${b.action}`;
      return left < right ? -1 : left > right ? 1 : 0;
    });

  return Object.freeze({
    validatorVersion: DEPENDENCY_MANIFEST_COVERAGE_VERSION,
    binding: Object.freeze({ ...delta.binding }),
    complete: delta.complete && manifests.every((manifest) => manifest.coverage === 'complete'),
    manifests: Object.freeze(manifests),
    counts: Object.freeze(counts),
  });
}
