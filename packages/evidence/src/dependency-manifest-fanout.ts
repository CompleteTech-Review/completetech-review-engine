import {
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewInput,
} from './dependency-review-delta.js';

export interface DependencyManifestFanoutGroup {
  readonly ecosystem: string;
  readonly packageName: string;
  readonly version: string;
  readonly action: 'added' | 'removed';
  readonly source: string;
  readonly manifests: readonly string[];
}

export interface DependencyManifestFanoutResult {
  readonly binding: DependencyReviewBinding;
  readonly completeness: 'complete' | 'incomplete';
  readonly status: 'complete' | 'inconclusive';
  readonly groups: readonly DependencyManifestFanoutGroup[];
}

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Groups normalized dependency changes without inferring upgrades or package moves. */
export function buildDependencyManifestFanout(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
): DependencyManifestFanoutResult {
  const delta = normalizeDependencyReviewDelta(trusted, input);
  const grouped = new Map<string, { key: readonly string[]; manifests: Set<string> }>();

  for (const change of delta.changes) {
    const key = [
      change.ecosystem,
      change.packageName,
      change.version,
      change.action,
      change.source,
    ] as const;
    const identity = JSON.stringify(key);
    let group = grouped.get(identity);
    if (!group) {
      group = { key, manifests: new Set() };
      grouped.set(identity, group);
    }
    group.manifests.add(change.manifest);
  }

  const groups = [...grouped.values()]
    .sort((left, right) => {
      for (let index = 0; index < left.key.length; index += 1) {
        const comparison = compareStrings(left.key[index]!, right.key[index]!);
        if (comparison !== 0) return comparison;
      }
      return 0;
    })
    .map(({ key, manifests }) =>
      Object.freeze({
        ecosystem: key[0]!,
        packageName: key[1]!,
        version: key[2]!,
        action: key[3] as 'added' | 'removed',
        source: key[4]!,
        manifests: Object.freeze([...manifests].sort(compareStrings)),
      }),
    );

  return Object.freeze({
    binding: delta.binding,
    completeness: delta.complete ? 'complete' : 'incomplete',
    status: delta.complete ? 'complete' : 'inconclusive',
    groups: Object.freeze(groups),
  });
}
