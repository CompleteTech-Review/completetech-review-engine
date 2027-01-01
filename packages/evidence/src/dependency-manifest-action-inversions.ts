import { buildDependencyManifestFanout } from './dependency-manifest-fanout.js';
import type { DependencyReviewBinding, DependencyReviewInput } from './dependency-review-delta.js';

export interface DependencyManifestActionInversion {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
  readonly source: string;
  readonly addingManifests: readonly string[];
  readonly removingManifests: readonly string[];
  readonly sharedManifests: readonly string[];
}

export interface DependencyManifestActionInversionsResult {
  readonly binding: DependencyReviewBinding;
  readonly completeness: 'complete' | 'incomplete';
  readonly status: 'complete' | 'inconclusive';
  readonly inversions: readonly DependencyManifestActionInversion[];
}

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Finds exact dependency coordinates added and removed across the same review. */
export function buildDependencyManifestActionInversions(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): DependencyManifestActionInversionsResult {
  const fanout = buildDependencyManifestFanout(trusted, input);
  const grouped = new Map<
    string,
    {
      coordinate: readonly [string, string, string, string];
      adding: Set<string>;
      removing: Set<string>;
    }
  >();

  for (const group of fanout.groups) {
    const coordinate = [group.ecosystem, group.packageName, group.version, group.source] as const;
    const identity = JSON.stringify(coordinate);
    let entry = grouped.get(identity);
    if (!entry) {
      entry = { coordinate, adding: new Set(), removing: new Set() };
      grouped.set(identity, entry);
    }
    const paths = group.action === 'added' ? entry.adding : entry.removing;
    for (const path of group.manifests) paths.add(path);
  }

  const inversions = [...grouped.values()]
    .filter(({ adding, removing }) => adding.size > 0 && removing.size > 0)
    .sort((left, right) => {
      for (let index = 0; index < left.coordinate.length; index += 1) {
        const comparison = compareStrings(left.coordinate[index]!, right.coordinate[index]!);
        if (comparison !== 0) return comparison;
      }
      return 0;
    })
    .map(({ coordinate, adding, removing }) => {
      const addingManifests = [...adding].sort(compareStrings);
      const removingManifests = [...removing].sort(compareStrings);
      const removingSet = new Set(removingManifests);
      return Object.freeze({
        ecosystem: coordinate[0],
        packageName: coordinate[1],
        version: coordinate[2],
        source: coordinate[3],
        addingManifests: Object.freeze(addingManifests),
        removingManifests: Object.freeze(removingManifests),
        sharedManifests: Object.freeze(addingManifests.filter((path) => removingSet.has(path))),
      });
    });

  return Object.freeze({
    binding: fanout.binding,
    completeness: fanout.completeness,
    status: fanout.status,
    inversions: Object.freeze(inversions),
  });
}
