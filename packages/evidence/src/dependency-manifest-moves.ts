import type {
  DependencyReviewBinding,
  NormalizedDependencyReviewDelta,
} from './dependency-review-delta.js';

type DeltaChange = NormalizedDependencyReviewDelta['changes'][number];

export interface DependencyManifestMove {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
  readonly source: string;
  readonly from: string;
  readonly to: string;
}

export interface AmbiguousDependencyManifestMove {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
  readonly source: string;
  readonly removedManifests: readonly string[];
  readonly addedManifests: readonly string[];
}

export interface DependencyManifestMoveAssessment {
  readonly binding: DependencyReviewBinding;
  readonly complete: boolean;
  readonly moves: readonly DependencyManifestMove[];
  readonly additions: readonly DeltaChange[];
  readonly removals: readonly DeltaChange[];
  readonly ambiguous: readonly AmbiguousDependencyManifestMove[];
}

function compare(left: unknown, right: unknown): number {
  const a = JSON.stringify(left);
  const b = JSON.stringify(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function identity(change: DeltaChange): string {
  return JSON.stringify([change.ecosystem, change.packageName, change.version, change.source]);
}

function freezeChanges(changes: DeltaChange[]): readonly DeltaChange[] {
  return Object.freeze(changes.map((change) => Object.freeze({ ...change })));
}

/** Finds exact package moves within one normalized, revision-bound dependency delta. */
export function assessDependencyManifestMoves(
  delta: NormalizedDependencyReviewDelta,
): DependencyManifestMoveAssessment {
  const additions: DeltaChange[] = [];
  const removals: DeltaChange[] = [];
  const moves: DependencyManifestMove[] = [];
  const ambiguous: AmbiguousDependencyManifestMove[] = [];

  if (delta.complete) {
    const groups = new Map<string, { added: DeltaChange[]; removed: DeltaChange[] }>();
    for (const change of delta.changes) {
      const key = identity(change);
      const group = groups.get(key) ?? { added: [], removed: [] };
      (change.action === 'added' ? group.added : group.removed).push(change);
      groups.set(key, group);
    }

    for (const group of groups.values()) {
      const added = group.added.toSorted((a, b) => compare(a.manifest, b.manifest));
      const removed = group.removed.toSorted((a, b) => compare(a.manifest, b.manifest));
      if (
        added.length === 1 &&
        removed.length === 1 &&
        added[0]!.manifest !== removed[0]!.manifest
      ) {
        const change = added[0]!;
        moves.push({
          ecosystem: change.ecosystem,
          packageName: change.packageName,
          version: change.version,
          source: change.source,
          from: removed[0]!.manifest,
          to: change.manifest,
        });
      } else {
        additions.push(...added);
        removals.push(...removed);
        if (added.length > 0 && removed.length > 0 && (added.length > 1 || removed.length > 1)) {
          const change = added[0] ?? removed[0]!;
          ambiguous.push({
            ecosystem: change.ecosystem,
            packageName: change.packageName,
            version: change.version,
            source: change.source,
            removedManifests: removed.map((item) => item.manifest),
            addedManifests: added.map((item) => item.manifest),
          });
        }
      }
    }
  } else {
    additions.push(...delta.changes.filter((change) => change.action === 'added'));
    removals.push(...delta.changes.filter((change) => change.action === 'removed'));
  }

  moves.sort((a, b) =>
    compare(
      [a.ecosystem, a.packageName, a.version, a.source, a.from, a.to],
      [b.ecosystem, b.packageName, b.version, b.source, b.from, b.to],
    ),
  );
  ambiguous.sort((a, b) =>
    compare(
      [a.ecosystem, a.packageName, a.version, a.source],
      [b.ecosystem, b.packageName, b.version, b.source],
    ),
  );
  additions.sort((a, b) =>
    compare(
      [a.ecosystem, a.packageName, a.manifest, a.version, a.source],
      [b.ecosystem, b.packageName, b.manifest, b.version, b.source],
    ),
  );
  removals.sort((a, b) =>
    compare(
      [a.ecosystem, a.packageName, a.manifest, a.version, a.source],
      [b.ecosystem, b.packageName, b.manifest, b.version, b.source],
    ),
  );

  return Object.freeze({
    binding: Object.freeze({ ...delta.binding }),
    complete: delta.complete,
    moves: Object.freeze(moves.map((move) => Object.freeze(move))),
    additions: freezeChanges(additions),
    removals: freezeChanges(removals),
    ambiguous: Object.freeze(
      ambiguous.map((group) =>
        Object.freeze({
          ...group,
          removedManifests: Object.freeze([...group.removedManifests]),
          addedManifests: Object.freeze([...group.addedManifests]),
        }),
      ),
    ),
  });
}
