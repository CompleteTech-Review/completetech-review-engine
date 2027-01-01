import {
  buildDependencyManifestFanout,
  type DependencyManifestFanoutGroup,
} from './dependency-manifest-fanout.js';
import type { DependencyReviewBinding, DependencyReviewInput } from './dependency-review-delta.js';

interface ManifestObservations {
  readonly manifest: string;
  readonly observedCount: number;
}

interface IntersectionObservations {
  readonly binding: DependencyReviewBinding;
  readonly evidenceLevel: 'static_tool';
  readonly left: ManifestObservations;
  readonly right: ManifestObservations;
  readonly shared: readonly DependencyManifestFanoutGroup[];
}

export type DependencyManifestIntersectionResult = IntersectionObservations &
  (
    | {
        readonly status: 'complete';
        readonly completeness: 'complete';
        readonly leftOnly: readonly DependencyManifestFanoutGroup[];
        readonly rightOnly: readonly DependencyManifestFanoutGroup[];
      }
    | {
        readonly status: 'inconclusive';
        readonly completeness: 'incomplete';
        readonly leftOnly: null;
        readonly rightOnly: null;
        readonly unmatched: readonly DependencyManifestFanoutGroup[];
      }
  );

// Selectors can be absent from the delta, so apply its path rules independently.
function validManifest(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 1024 &&
    path.trim() === path &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Compare observed changes in caller order without inferring the state of either file. */
export function buildDependencyManifestIntersection(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
  left: string,
  right: string,
): DependencyManifestIntersectionResult {
  if (!validManifest(left) || !validManifest(right) || left === right) {
    throw new Error('invalid manifest pair');
  }

  // Fanout calls normalizeDependencyReviewDelta on the entire review before grouping exact tuples.
  const fanout = buildDependencyManifestFanout(trusted, input);
  const shared: DependencyManifestFanoutGroup[] = [];
  const leftOnly: DependencyManifestFanoutGroup[] = [];
  const rightOnly: DependencyManifestFanoutGroup[] = [];
  const unmatched: DependencyManifestFanoutGroup[] = [];
  let leftCount = 0;
  let rightCount = 0;

  for (const group of fanout.groups) {
    const manifests = group.manifests.filter((path) => path === left || path === right);
    if (manifests.length === 0) continue;
    const observation = Object.freeze({ ...group, manifests: Object.freeze(manifests) });
    if (manifests.includes(left)) leftCount++;
    if (manifests.includes(right)) rightCount++;

    if (manifests.length === 2) shared.push(observation);
    else if (fanout.status === 'inconclusive') unmatched.push(observation);
    else if (manifests[0] === left) leftOnly.push(observation);
    else rightOnly.push(observation);
  }

  const { repository, baseSha, headSha } = fanout.binding;
  const observations: IntersectionObservations = {
    binding: Object.freeze({ repository, baseSha, headSha }),
    evidenceLevel: 'static_tool',
    left: Object.freeze({ manifest: left, observedCount: leftCount }),
    right: Object.freeze({ manifest: right, observedCount: rightCount }),
    shared: Object.freeze(shared),
  };
  if (fanout.status === 'inconclusive') {
    return Object.freeze({
      ...observations,
      status: 'inconclusive',
      completeness: 'incomplete',
      leftOnly: null,
      rightOnly: null,
      unmatched: Object.freeze(unmatched),
    });
  }
  return Object.freeze({
    ...observations,
    status: 'complete',
    completeness: 'complete',
    leftOnly: Object.freeze(leftOnly),
    rightOnly: Object.freeze(rightOnly),
  });
}
