import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  type DependencyReviewBinding,
  type NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';
import {
  analyzeDependencyVersionCoexistence,
  type DependencyBaseInventory,
  type DependencyCoordinate,
} from './dependency-version-coexistence.js';

/** Package-private static detector for source/version pairing changes. */
export const DEPENDENCY_SOURCE_VERSION_COUPLING_VERSION = '1.0.0';

export interface DependencySourceVersionPair {
  readonly manifest: string;
  readonly source: string;
  readonly version: string;
}

export interface DependencySourceVersionCouplingGroup {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly removed: readonly DependencySourceVersionPair[];
  readonly added: readonly DependencySourceVersionPair[];
}

export interface DependencySourceVersionCouplingReport {
  readonly analyzerVersion: typeof DEPENDENCY_SOURCE_VERSION_COUPLING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly groups: readonly DependencySourceVersionCouplingGroup[];
}

export class DependencySourceVersionCouplingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DependencySourceVersionCouplingError';
  }
}

const key = (value: readonly string[]) => JSON.stringify(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (item: DependencyCoordinate) => key([item.manifest, item.source, item.version]);
const slotKey = (item: DependencyCoordinate) =>
  key([item.ecosystem, item.packageName, item.manifest]);

function sameBinding(a: DependencyReviewBinding, b: DependencyReviewBinding): boolean {
  return a.repository === b.repository && a.baseSha === b.baseSha && a.headSha === b.headSha;
}

/** Reconstructs exact pairs and reports coupling only when source and version marginals are stable. */
export function analyzeDependencySourceVersionCoupling(
  trusted: DependencyReviewBinding,
  base: DependencyBaseInventory,
  delta: NormalizedDependencyReviewDelta,
): DependencySourceVersionCouplingReport {
  if (
    !trusted ||
    !base ||
    !delta ||
    base.binding.repository !== trusted.repository ||
    !sameBinding(base.binding, trusted) ||
    delta.validatorVersion !== DEPENDENCY_REVIEW_DELTA_VERSION ||
    !sameBinding(delta.binding, trusted) ||
    !Array.isArray(base.dependencies) ||
    !Array.isArray(delta.changes) ||
    typeof base.complete !== 'boolean' ||
    typeof delta.complete !== 'boolean'
  )
    throw new DependencySourceVersionCouplingError('invalid source-version coupling input');

  // Reuse the established envelope, coordinate, completeness, and bound validation contract.
  analyzeDependencyVersionCoexistence(trusted, base, delta);

  const inconclusive = (status: 'inconclusive'): DependencySourceVersionCouplingReport =>
    Object.freeze({
      analyzerVersion: DEPENDENCY_SOURCE_VERSION_COUPLING_VERSION,
      evidenceLevel: 'static_tool',
      status,
      groups: Object.freeze([]),
    });
  if (!base.complete || !delta.complete) return inconclusive('inconclusive');

  const bySlot = new Map<string, DependencyCoordinate>();
  for (const item of base.dependencies) {
    const slot = slotKey(item);
    const prior = bySlot.get(slot);
    if (prior && (prior.source !== item.source || prior.version !== item.version)) {
      throw new DependencySourceVersionCouplingError(
        'ambiguous duplicate base dependency coordinate',
      );
    }
    bySlot.set(slot, item);
  }
  const head = new Map(bySlot);
  const changes = new Map<
    string,
    { removed?: DependencyCoordinate; added?: DependencyCoordinate }
  >();
  for (const change of delta.changes) {
    const slot = slotKey(change);
    const pair = changes.get(slot) ?? {};
    const coordinate: DependencyCoordinate = {
      packageName: change.packageName,
      ecosystem: change.ecosystem,
      manifest: change.manifest,
      source: change.source,
      version: change.version,
    };
    if (change.action === 'removed') {
      if (pair.removed)
        throw new DependencySourceVersionCouplingError('ambiguous duplicate dependency removal');
      pair.removed = coordinate;
    } else {
      if (pair.added)
        throw new DependencySourceVersionCouplingError('ambiguous duplicate dependency addition');
      pair.added = coordinate;
    }
    changes.set(slot, pair);
  }
  for (const [slot, pair] of changes) {
    const prior = bySlot.get(slot);
    if (pair.removed) {
      if (
        !prior ||
        prior.source !== pair.removed.source ||
        prior.version !== pair.removed.version
      ) {
        throw new DependencySourceVersionCouplingError(
          'impossible removal: pair does not match base inventory',
        );
      }
      head.delete(slot);
    }
    if (pair.added) {
      if (prior && !pair.removed)
        throw new DependencySourceVersionCouplingError(
          'impossible addition: dependency already present',
        );
      head.set(slot, pair.added);
    }
  }

  const groups = new Map<
    string,
    {
      ecosystem: string;
      packageName: string;
      before: DependencyCoordinate[];
      after: DependencyCoordinate[];
    }
  >();
  const add = (items: Iterable<DependencyCoordinate>, side: 'before' | 'after') => {
    for (const item of items) {
      const id = key([item.ecosystem, item.packageName]);
      const group = groups.get(id) ?? {
        ecosystem: item.ecosystem,
        packageName: item.packageName,
        before: [],
        after: [],
      };
      group[side].push(item);
      groups.set(id, group);
    }
  };
  add(bySlot.values(), 'before');
  add(head.values(), 'after');
  const result: DependencySourceVersionCouplingGroup[] = [];
  for (const group of groups.values()) {
    const beforePairs = new Set(group.before.map(pairKey));
    const afterPairs = new Set(group.after.map(pairKey));
    const sourcesBefore = new Set(group.before.map((item) => item.source));
    const sourcesAfter = new Set(group.after.map((item) => item.source));
    const versionsBefore = new Set(group.before.map((item) => item.version));
    const versionsAfter = new Set(group.after.map((item) => item.version));
    const equal = (a: Set<string>, b: Set<string>) =>
      a.size === b.size && [...a].every((v) => b.has(v));
    if (
      equal(sourcesBefore, sourcesAfter) &&
      equal(versionsBefore, versionsAfter) &&
      [...beforePairs].some((v) => !afterPairs.has(v)) &&
      [...afterPairs].some((v) => !beforePairs.has(v))
    ) {
      const toPair = (value: string): DependencySourceVersionPair => {
        const [manifest, source, version] = JSON.parse(value) as [string, string, string];
        return Object.freeze({ manifest, source, version });
      };
      result.push(
        Object.freeze({
          ecosystem: group.ecosystem,
          packageName: group.packageName,
          removed: Object.freeze(
            [...beforePairs]
              .filter((v) => !afterPairs.has(v))
              .map(toPair)
              .sort((a, b) =>
                compare(
                  key([a.manifest, a.source, a.version]),
                  key([b.manifest, b.source, b.version]),
                ),
              ),
          ),
          added: Object.freeze(
            [...afterPairs]
              .filter((v) => !beforePairs.has(v))
              .map(toPair)
              .sort((a, b) =>
                compare(
                  key([a.manifest, a.source, a.version]),
                  key([b.manifest, b.source, b.version]),
                ),
              ),
          ),
        }),
      );
    }
  }
  result.sort((a, b) =>
    compare(key([a.ecosystem, a.packageName]), key([b.ecosystem, b.packageName])),
  );
  return Object.freeze({
    analyzerVersion: DEPENDENCY_SOURCE_VERSION_COUPLING_VERSION,
    evidenceLevel: 'static_tool',
    status: 'complete',
    groups: Object.freeze(result),
  });
}
