import {
  buildDependencyManifestFanout,
  type DependencyManifestFanoutGroup,
} from './dependency-manifest-fanout.js';
import type { DependencyReviewBinding, DependencyReviewInput } from './dependency-review-delta.js';

const DEFAULT_PAIR_LIMIT = 100;
const MAX_PAIR_LIMIT = 500;

export interface DependencyManifestContainmentPair {
  readonly left: string;
  readonly right: string;
  readonly leftObservedCount: number;
  readonly rightObservedCount: number;
  readonly sharedCount: number;
  readonly relation: 'left-subset' | 'right-subset' | 'equal' | 'overlap' | 'disjoint';
  readonly shared: readonly DependencyManifestFanoutGroup[];
  readonly leftOnly: readonly DependencyManifestFanoutGroup[] | null;
  readonly rightOnly: readonly DependencyManifestFanoutGroup[] | null;
}

export interface DependencyManifestContainmentResult {
  readonly binding: DependencyReviewBinding;
  readonly evidenceLevel: 'static_tool';
  readonly completeness: 'complete' | 'incomplete';
  readonly pairs: readonly DependencyManifestContainmentPair[];
  readonly truncated: boolean;
}

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Compare exact observed change sets for bounded pairs of manifests. */
export function buildDependencyManifestContainment(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
  pairLimit = DEFAULT_PAIR_LIMIT,
): DependencyManifestContainmentResult {
  if (!Number.isInteger(pairLimit) || pairLimit < 1 || pairLimit > MAX_PAIR_LIMIT) {
    throw new Error('invalid manifest pair limit');
  }

  const fanout = buildDependencyManifestFanout(trusted, input);
  const manifestGroups = new Map<string, DependencyManifestFanoutGroup[]>();
  for (const group of fanout.groups) {
    for (const manifest of group.manifests) {
      const groups = manifestGroups.get(manifest) ?? [];
      groups.push(group);
      manifestGroups.set(manifest, groups);
    }
  }

  const manifests = [...manifestGroups.keys()].sort(compareStrings);
  const pairs: DependencyManifestContainmentPair[] = [];
  let truncated = false;
  for (let leftIndex = 0; leftIndex < manifests.length; leftIndex += 1) {
    const left = manifests[leftIndex]!;
    const leftGroups = manifestGroups.get(left)!;
    for (let rightIndex = leftIndex + 1; rightIndex < manifests.length; rightIndex += 1) {
      const right = manifests[rightIndex]!;
      const rightGroups = manifestGroups.get(right)!;
      const rightKeys = new Set(rightGroups.map(groupKey));
      const leftKeys = new Set(leftGroups.map(groupKey));
      const shared = leftGroups.filter((group) => rightKeys.has(groupKey(group)));
      if (fanout.status === 'inconclusive' && shared.length === 0) continue;
      if (pairs.length === pairLimit) {
        truncated = true;
        break;
      }
      const leftOnly = leftGroups.filter((group) => !rightKeys.has(groupKey(group)));
      const rightOnly = rightGroups.filter((group) => !leftKeys.has(groupKey(group)));
      let relation: DependencyManifestContainmentPair['relation'] = 'overlap';
      if (fanout.status === 'complete') {
        if (leftOnly.length === 0 && rightOnly.length === 0) relation = 'equal';
        else if (leftOnly.length === 0) relation = 'left-subset';
        else if (rightOnly.length === 0) relation = 'right-subset';
        else if (shared.length === 0) relation = 'disjoint';
      }
      pairs.push(
        Object.freeze({
          left,
          right,
          leftObservedCount: leftGroups.length,
          rightObservedCount: rightGroups.length,
          sharedCount: shared.length,
          relation,
          shared: Object.freeze(shared),
          leftOnly: fanout.status === 'complete' ? Object.freeze(leftOnly) : null,
          rightOnly: fanout.status === 'complete' ? Object.freeze(rightOnly) : null,
        }),
      );
    }
    if (truncated) break;
  }

  return Object.freeze({
    binding: fanout.binding,
    evidenceLevel: 'static_tool',
    completeness: fanout.completeness,
    pairs: Object.freeze(pairs),
    truncated,
  });
}

function groupKey(group: DependencyManifestFanoutGroup): string {
  return JSON.stringify([
    group.ecosystem,
    group.packageName,
    group.version,
    group.action,
    group.source,
  ]);
}
