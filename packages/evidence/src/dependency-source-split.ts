import {
  normalizeDependencyReviewDelta,
  type DEPENDENCY_REVIEW_DELTA_VERSION,
  type DependencyReviewBinding,
  type DependencyReviewInput,
} from './dependency-review-delta.js';

export interface DependencySourceManifestAssociation {
  readonly source: string;
  readonly manifests: readonly string[];
}

export interface DependencySourceSplit {
  readonly kind: 'addition-split';
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
  readonly added: readonly DependencySourceManifestAssociation[];
  readonly removed: readonly DependencySourceManifestAssociation[];
  readonly hasRemoval: boolean;
}

export interface DependencySourceReplacement {
  readonly kind: 'source-replacement';
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
  readonly added: readonly DependencySourceManifestAssociation[];
  readonly removed: readonly DependencySourceManifestAssociation[];
}

export interface DependencySourceSplitResult {
  readonly validatorVersion: typeof DEPENDENCY_REVIEW_DELTA_VERSION;
  readonly binding: DependencyReviewBinding;
  readonly completeness: 'complete' | 'incomplete';
  readonly status: 'complete' | 'inconclusive';
  readonly scope: 'change-set-only';
  readonly splits: readonly DependencySourceSplit[];
  readonly replacements: readonly DependencySourceReplacement[];
}

interface SourceAccumulator {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
  readonly added: Map<string, Set<string>>;
  readonly removed: Map<string, Set<string>>;
}

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function recordAssociation(map: Map<string, Set<string>>, source: string, manifest: string): void {
  let manifests = map.get(source);
  if (!manifests) {
    manifests = new Set();
    map.set(source, manifests);
  }
  manifests.add(manifest);
}

function freezeAssociations(
  map: Map<string, Set<string>>,
): readonly DependencySourceManifestAssociation[] {
  return Object.freeze(
    [...map.entries()]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([source, manifests]) =>
        Object.freeze({
          source,
          manifests: Object.freeze([...manifests].sort(compareStrings)),
        }),
      ),
  );
}

function compareIdentity(left: SourceAccumulator, right: SourceAccumulator): number {
  return (
    compareStrings(left.ecosystem, right.ecosystem) ||
    compareStrings(left.packageName, right.packageName) ||
    compareStrings(left.version, right.version)
  );
}

/**
 * Finds newly added references to the same ecosystem, package name, and exact version
 * from distinct sources across different manifests within this change set.
 * Distinguishes addition splits from source replacements involving a removal.
 * Output is linear in distinct sources and never classifies any source as unsafe.
 */
export function analyzeDependencySourceSplits(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): DependencySourceSplitResult {
  const delta = normalizeDependencyReviewDelta(trusted, input);
  const grouped = new Map<string, SourceAccumulator>();

  for (const change of delta.changes) {
    const identity = JSON.stringify([change.ecosystem, change.packageName, change.version]);
    let entry = grouped.get(identity);
    if (!entry) {
      entry = {
        ecosystem: change.ecosystem,
        packageName: change.packageName,
        version: change.version,
        added: new Map(),
        removed: new Map(),
      };
      grouped.set(identity, entry);
    }
    if (change.action === 'added') {
      recordAssociation(entry.added, change.source, change.manifest);
    } else {
      recordAssociation(entry.removed, change.source, change.manifest);
    }
  }

  const splits: DependencySourceSplit[] = [];
  const replacements: DependencySourceReplacement[] = [];

  for (const entry of [...grouped.values()].sort(compareIdentity)) {
    if (entry.added.size === 0) continue;

    const addedManifestCount = new Set(
      [...entry.added.values()].flatMap((manifests) => [...manifests]),
    ).size;

    if (entry.added.size >= 2 && addedManifestCount >= 2) {
      splits.push(
        Object.freeze({
          kind: 'addition-split' as const,
          ecosystem: entry.ecosystem,
          packageName: entry.packageName,
          version: entry.version,
          added: freezeAssociations(entry.added),
          removed: freezeAssociations(entry.removed),
          hasRemoval: entry.removed.size > 0,
        }),
      );
      continue;
    }

    if (entry.added.size === 1 && entry.removed.size > 0) {
      const [addedSource] = entry.added.keys();
      const hasDifferentRemovedSource = [...entry.removed.keys()].some(
        (removedSource) => removedSource !== addedSource,
      );
      if (hasDifferentRemovedSource) {
        replacements.push(
          Object.freeze({
            kind: 'source-replacement' as const,
            ecosystem: entry.ecosystem,
            packageName: entry.packageName,
            version: entry.version,
            added: freezeAssociations(entry.added),
            removed: freezeAssociations(entry.removed),
          }),
        );
      }
    }
  }

  return Object.freeze({
    validatorVersion: delta.validatorVersion,
    binding: delta.binding,
    completeness: delta.complete ? 'complete' : 'incomplete',
    status: delta.complete ? 'complete' : 'inconclusive',
    scope: 'change-set-only',
    splits: Object.freeze(splits),
    replacements: Object.freeze(replacements),
  });
}
