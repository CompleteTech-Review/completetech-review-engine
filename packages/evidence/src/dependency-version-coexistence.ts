import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  type DependencyReviewBinding,
  type NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';

/** Static reconciliation of exact dependency versions across manifests for SupplyShield. */
export const DEPENDENCY_VERSION_COEXISTENCE_VERSION = '1.0.0';

const RECORD_LIMIT = 10_000;
const REPOSITORY_LIMIT = 256;
const ECOSYSTEM_LIMIT = 64;
const PACKAGE_LIMIT = 512;
const MANIFEST_LIMIT = 1024;
const VERSION_LIMIT = 256;
const SOURCE_LIMIT = 512;

const shaPattern = /^[a-f0-9]{40}$/u;
const repositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const ecosystemPattern = /^[A-Za-z][A-Za-z0-9._+-]*$/u;
const tokenPattern = /^[A-Za-z0-9][A-Za-z0-9._+:@/-]*$/u;
const packageNamePattern = /^@?[A-Za-z0-9][A-Za-z0-9._+:@/-]*$/u;

const STATIC_DISCLAIMERS: readonly string[] = Object.freeze([
  'Static evidence only: compares exact version strings without inferring semantic or runtime compatibility.',
  'No packages, registries, advisories, or live GitHub endpoints were fetched.',
  'Completeness flags are caller-supplied and not independently verified by this analyzer.',
]);

export interface DependencyCoordinate {
  readonly packageName: string;
  readonly ecosystem: string;
  readonly manifest: string;
  readonly version: string;
  readonly source: string;
}

export interface DependencyBaseInventory {
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly dependencies: readonly DependencyCoordinate[];
}

export interface DependencyVersionOccurrence {
  readonly version: string;
  readonly manifest: string;
  readonly source: string;
}

export type DependencyCoexistenceStatus = 'new_split' | 'resolved_split' | 'unchanged_split';

export interface DependencyCoexistenceEntry {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly status: DependencyCoexistenceStatus;
  readonly baseVersions: readonly string[];
  readonly headVersions: readonly string[];
  readonly baseOccurrences: readonly DependencyVersionOccurrence[];
  readonly headOccurrences: readonly DependencyVersionOccurrence[];
}

export interface DependencyVersionCoexistenceSummary {
  readonly baseCoordinateCount: number;
  readonly headCoordinateCount: number | null;
  readonly deltaChangeCount: number;
  readonly newSplitCount: number;
  readonly resolvedSplitCount: number;
  readonly unchangedSplitCount: number;
}

export interface DependencyVersionCoexistenceReport {
  readonly analyzerVersion: typeof DEPENDENCY_VERSION_COEXISTENCE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly binding: DependencyReviewBinding;
  readonly status: 'complete' | 'inconclusive';
  readonly baseComplete: boolean;
  readonly deltaComplete: boolean;
  readonly newSplits: readonly DependencyCoexistenceEntry[];
  readonly resolvedSplits: readonly DependencyCoexistenceEntry[];
  readonly unchangedSplits: readonly DependencyCoexistenceEntry[];
  readonly summary: DependencyVersionCoexistenceSummary;
  readonly disclaimers: readonly string[];
}

export class DependencyVersionCoexistenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DependencyVersionCoexistenceError';
  }
}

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
    repositoryPattern.test(candidate.repository) &&
    typeof candidate.baseSha === 'string' &&
    shaPattern.test(candidate.baseSha) &&
    typeof candidate.headSha === 'string' &&
    shaPattern.test(candidate.headSha)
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

function validCoordinateFields(record: {
  readonly packageName: unknown;
  readonly ecosystem: unknown;
  readonly manifest: unknown;
  readonly version: unknown;
  readonly source: unknown;
}): record is DependencyCoordinate {
  return (
    validText(record.packageName, PACKAGE_LIMIT) &&
    packageNamePattern.test(record.packageName) &&
    validText(record.ecosystem, ECOSYSTEM_LIMIT) &&
    ecosystemPattern.test(record.ecosystem) &&
    validManifest(record.manifest) &&
    validText(record.version, VERSION_LIMIT) &&
    tokenPattern.test(record.version) &&
    validText(record.source, SOURCE_LIMIT) &&
    tokenPattern.test(record.source)
  );
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function slotKey(ecosystem: string, packageName: string, manifest: string): string {
  return JSON.stringify([ecosystem, packageName, manifest]);
}

function packageKey(ecosystem: string, packageName: string): string {
  return JSON.stringify([ecosystem, packageName]);
}

function normalizeBaseInventory(
  trusted: DependencyReviewBinding,
  base: DependencyBaseInventory,
): { readonly complete: boolean; readonly bySlot: Map<string, DependencyCoordinate> } {
  if (
    !base ||
    typeof base !== 'object' ||
    Array.isArray(base) ||
    !validBinding(base.binding) ||
    !sameBinding(trusted, base.binding) ||
    typeof base.complete !== 'boolean' ||
    !Array.isArray(base.dependencies) ||
    base.dependencies.length > RECORD_LIMIT
  ) {
    throw new DependencyVersionCoexistenceError('invalid coexistence input: base inventory');
  }

  const bySlot = new Map<string, DependencyCoordinate>();
  for (const item of base.dependencies) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || !validCoordinateFields(item)) {
      throw new DependencyVersionCoexistenceError('invalid coexistence input: base coordinate');
    }
    const normalized: DependencyCoordinate = Object.freeze({
      packageName: item.packageName,
      ecosystem: item.ecosystem,
      manifest: item.manifest,
      version: item.version,
      source: item.source,
    });
    const key = slotKey(normalized.ecosystem, normalized.packageName, normalized.manifest);
    const prior = bySlot.get(key);
    if (prior) {
      if (prior.version !== normalized.version || prior.source !== normalized.source) {
        throw new DependencyVersionCoexistenceError(
          'ambiguous duplicate base dependency coordinate',
        );
      }
      continue;
    }
    bySlot.set(key, normalized);
  }

  return { complete: base.complete, bySlot };
}

interface ValidatedDeltaChange extends DependencyCoordinate {
  readonly action: 'added' | 'removed';
}

function normalizeDeltaChanges(
  trusted: DependencyReviewBinding,
  delta: NormalizedDependencyReviewDelta,
): {
  readonly complete: boolean;
  readonly count: number;
  readonly bySlot: Map<string, { added?: ValidatedDeltaChange; removed?: ValidatedDeltaChange }>;
} {
  if (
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
    throw new DependencyVersionCoexistenceError('invalid coexistence input: dependency delta');
  }

  const byIdentity = new Map<string, ValidatedDeltaChange>();
  const bySlot = new Map<
    string,
    { added?: ValidatedDeltaChange; removed?: ValidatedDeltaChange }
  >();

  for (const change of delta.changes) {
    if (!change || typeof change !== 'object' || Array.isArray(change)) {
      throw new DependencyVersionCoexistenceError('invalid coexistence input: delta change');
    }
    const { action } = change;
    if ((action !== 'added' && action !== 'removed') || !validCoordinateFields(change)) {
      throw new DependencyVersionCoexistenceError('invalid coexistence input: delta change');
    }
    const normalized: ValidatedDeltaChange = Object.freeze({
      packageName: change.packageName,
      ecosystem: change.ecosystem,
      manifest: change.manifest,
      action,
      version: change.version,
      source: change.source,
    });
    const identity = JSON.stringify([
      normalized.ecosystem,
      normalized.packageName,
      normalized.manifest,
      normalized.action,
    ]);
    const prior = byIdentity.get(identity);
    if (prior) {
      if (prior.version !== normalized.version || prior.source !== normalized.source) {
        throw new DependencyVersionCoexistenceError('ambiguous duplicate dependency review change');
      }
      continue;
    }
    byIdentity.set(identity, normalized);

    const slot = slotKey(normalized.ecosystem, normalized.packageName, normalized.manifest);
    const pair = bySlot.get(slot) ?? {};
    if (normalized.action === 'added') {
      pair.added = normalized;
    } else {
      pair.removed = normalized;
    }
    bySlot.set(slot, pair);
  }

  return { complete: delta.complete, count: byIdentity.size, bySlot };
}

function toSortedOccurrences(
  coordinates: readonly DependencyCoordinate[],
): readonly DependencyVersionOccurrence[] {
  const occurrences = coordinates.map((coord) =>
    Object.freeze({
      version: coord.version,
      manifest: coord.manifest,
      source: coord.source,
    }),
  );
  occurrences.sort((left, right) => {
    const byVersion = compareStrings(left.version, right.version);
    if (byVersion !== 0) return byVersion;
    const byManifest = compareStrings(left.manifest, right.manifest);
    if (byManifest !== 0) return byManifest;
    return compareStrings(left.source, right.source);
  });
  return Object.freeze(occurrences);
}

function uniqueSortedVersions(
  occurrences: readonly DependencyVersionOccurrence[],
): readonly string[] {
  const unique = [...new Set(occurrences.map((item) => item.version))];
  unique.sort(compareStrings);
  return Object.freeze(unique);
}

function groupByPackage(
  coordinates: Iterable<DependencyCoordinate>,
): Map<string, { ecosystem: string; packageName: string; items: DependencyCoordinate[] }> {
  const grouped = new Map<
    string,
    { ecosystem: string; packageName: string; items: DependencyCoordinate[] }
  >();
  for (const coord of coordinates) {
    const key = packageKey(coord.ecosystem, coord.packageName);
    const existing = grouped.get(key);
    if (existing) {
      existing.items.push(coord);
    } else {
      grouped.set(key, {
        ecosystem: coord.ecosystem,
        packageName: coord.packageName,
        items: [coord],
      });
    }
  }
  return grouped;
}

/**
 * Reconcile a caller-supplied base dependency inventory with a normalized Dependency Review delta
 * to distinguish newly coexisting exact versions from ordinary upgrades and resolved splits.
 */
export function analyzeDependencyVersionCoexistence(
  trusted: DependencyReviewBinding,
  base: DependencyBaseInventory,
  delta: NormalizedDependencyReviewDelta,
): DependencyVersionCoexistenceReport {
  if (!validBinding(trusted)) {
    throw new DependencyVersionCoexistenceError('invalid coexistence input: trusted binding');
  }

  const frozenBinding = Object.freeze({
    repository: trusted.repository,
    baseSha: trusted.baseSha,
    headSha: trusted.headSha,
  });

  const normalizedBase = normalizeBaseInventory(trusted, base);
  const normalizedDelta = normalizeDeltaChanges(trusted, delta);

  if (!normalizedBase.complete || !normalizedDelta.complete) {
    return Object.freeze({
      analyzerVersion: DEPENDENCY_VERSION_COEXISTENCE_VERSION,
      evidenceLevel: 'static_tool',
      binding: frozenBinding,
      status: 'inconclusive',
      baseComplete: normalizedBase.complete,
      deltaComplete: normalizedDelta.complete,
      newSplits: Object.freeze([]),
      resolvedSplits: Object.freeze([]),
      unchangedSplits: Object.freeze([]),
      summary: Object.freeze({
        baseCoordinateCount: normalizedBase.bySlot.size,
        headCoordinateCount: null,
        deltaChangeCount: normalizedDelta.count,
        newSplitCount: 0,
        resolvedSplitCount: 0,
        unchangedSplitCount: 0,
      }),
      disclaimers: STATIC_DISCLAIMERS,
    });
  }

  const headBySlot = new Map<string, DependencyCoordinate>(normalizedBase.bySlot);

  for (const [slot, pair] of normalizedDelta.bySlot.entries()) {
    const existing = normalizedBase.bySlot.get(slot);

    if (pair.removed) {
      if (!existing) {
        throw new DependencyVersionCoexistenceError(
          'impossible removal: dependency not present in base inventory',
        );
      }
      if (existing.version !== pair.removed.version) {
        throw new DependencyVersionCoexistenceError(
          'impossible removal: version does not match base inventory',
        );
      }
      headBySlot.delete(slot);
    }

    if (pair.added) {
      if (existing && !pair.removed) {
        throw new DependencyVersionCoexistenceError(
          'impossible addition: manifest already contains dependency version without removal',
        );
      }
      headBySlot.set(
        slot,
        Object.freeze({
          packageName: pair.added.packageName,
          ecosystem: pair.added.ecosystem,
          manifest: pair.added.manifest,
          version: pair.added.version,
          source: pair.added.source,
        }),
      );
    }
  }

  const baseGroups = groupByPackage(normalizedBase.bySlot.values());
  const headGroups = groupByPackage(headBySlot.values());
  const allPackageKeys = [...new Set([...baseGroups.keys(), ...headGroups.keys()])].sort(
    compareStrings,
  );

  const newSplits: DependencyCoexistenceEntry[] = [];
  const resolvedSplits: DependencyCoexistenceEntry[] = [];
  const unchangedSplits: DependencyCoexistenceEntry[] = [];

  for (const key of allPackageKeys) {
    const baseGroup = baseGroups.get(key);
    const headGroup = headGroups.get(key);
    const ecosystem = baseGroup?.ecosystem ?? headGroup?.ecosystem;
    const packageName = baseGroup?.packageName ?? headGroup?.packageName;
    if (ecosystem === undefined || packageName === undefined) continue;

    const baseOccurrences = toSortedOccurrences(baseGroup?.items ?? []);
    const headOccurrences = toSortedOccurrences(headGroup?.items ?? []);
    const baseVersions = uniqueSortedVersions(baseOccurrences);
    const headVersions = uniqueSortedVersions(headOccurrences);

    const baseSplit = baseVersions.length > 1;
    const headSplit = headVersions.length > 1;

    if (!baseSplit && headSplit) {
      newSplits.push(
        Object.freeze({
          ecosystem,
          packageName,
          status: 'new_split',
          baseVersions,
          headVersions,
          baseOccurrences,
          headOccurrences,
        }),
      );
    } else if (baseSplit && !headSplit) {
      resolvedSplits.push(
        Object.freeze({
          ecosystem,
          packageName,
          status: 'resolved_split',
          baseVersions,
          headVersions,
          baseOccurrences,
          headOccurrences,
        }),
      );
    } else if (baseSplit && headSplit) {
      unchangedSplits.push(
        Object.freeze({
          ecosystem,
          packageName,
          status: 'unchanged_split',
          baseVersions,
          headVersions,
          baseOccurrences,
          headOccurrences,
        }),
      );
    }
  }

  return Object.freeze({
    analyzerVersion: DEPENDENCY_VERSION_COEXISTENCE_VERSION,
    evidenceLevel: 'static_tool',
    binding: frozenBinding,
    status: 'complete',
    baseComplete: true,
    deltaComplete: true,
    newSplits: Object.freeze(newSplits),
    resolvedSplits: Object.freeze(resolvedSplits),
    unchangedSplits: Object.freeze(unchangedSplits),
    summary: Object.freeze({
      baseCoordinateCount: normalizedBase.bySlot.size,
      headCoordinateCount: headBySlot.size,
      deltaChangeCount: normalizedDelta.count,
      newSplitCount: newSplits.length,
      resolvedSplitCount: resolvedSplits.length,
      unchangedSplitCount: unchangedSplits.length,
    }),
    disclaimers: STATIC_DISCLAIMERS,
  });
}
