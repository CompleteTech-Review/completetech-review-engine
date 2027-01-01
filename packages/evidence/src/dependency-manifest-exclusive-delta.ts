import { buildDependencyManifestIntersection } from './dependency-manifest-intersection.js';
import type { DependencyManifestFanoutGroup } from './dependency-manifest-fanout.js';
import type { DependencyReviewBinding, DependencyReviewInput } from './dependency-review-delta.js';

export interface DependencyManifestExclusiveSideBase {
  readonly manifest: string;
  readonly observedCount: number;
  readonly observedOnly: readonly DependencyManifestFanoutGroup[];
}

export interface CompleteDependencyManifestExclusiveSide extends DependencyManifestExclusiveSideBase {
  readonly exclusive: readonly DependencyManifestFanoutGroup[];
}

export interface IncompleteDependencyManifestExclusiveSide extends DependencyManifestExclusiveSideBase {
  readonly exclusive: null;
}

interface ExclusiveDeltaBase {
  readonly binding: DependencyReviewBinding;
  readonly evidenceLevel: 'static_tool';
  readonly shared: readonly DependencyManifestFanoutGroup[];
}

export type DependencyManifestExclusiveDeltaResult = ExclusiveDeltaBase &
  (
    | {
        readonly status: 'complete';
        readonly completeness: 'complete';
        readonly absenceProven: true;
        readonly left: CompleteDependencyManifestExclusiveSide;
        readonly right: CompleteDependencyManifestExclusiveSide;
      }
    | {
        readonly status: 'inconclusive';
        readonly completeness: 'incomplete';
        readonly absenceProven: false;
        readonly left: IncompleteDependencyManifestExclusiveSide;
        readonly right: IncompleteDependencyManifestExclusiveSide;
      }
  );

/**
 * List exact per-manifest differences alongside shared matches for a pair of manifests.
 *
 * When the underlying review is incomplete, observed one-sided tuples remain under
 * `observedOnly` while `exclusive` stays `null` and `absenceProven` is `false` so
 * missing pages are never mistaken for proven absence.
 */
export function buildDependencyManifestExclusiveDelta(
  trusted: DependencyReviewBinding,
  input: DependencyReviewInput,
  left: string,
  right: string,
): DependencyManifestExclusiveDeltaResult {
  const intersection = buildDependencyManifestIntersection(trusted, input, left, right);
  const { binding, evidenceLevel, shared } = intersection;

  if (intersection.status === 'complete') {
    const leftSide: CompleteDependencyManifestExclusiveSide = Object.freeze({
      manifest: intersection.left.manifest,
      observedCount: intersection.left.observedCount,
      observedOnly: intersection.leftOnly,
      exclusive: intersection.leftOnly,
    });
    const rightSide: CompleteDependencyManifestExclusiveSide = Object.freeze({
      manifest: intersection.right.manifest,
      observedCount: intersection.right.observedCount,
      observedOnly: intersection.rightOnly,
      exclusive: intersection.rightOnly,
    });

    return Object.freeze({
      binding,
      evidenceLevel,
      status: 'complete',
      completeness: 'complete',
      absenceProven: true,
      shared,
      left: leftSide,
      right: rightSide,
    });
  }

  const leftObservedOnly = Object.freeze(
    intersection.unmatched.filter((group) => group.manifests[0] === left),
  );
  const rightObservedOnly = Object.freeze(
    intersection.unmatched.filter((group) => group.manifests[0] === right),
  );

  const leftSide: IncompleteDependencyManifestExclusiveSide = Object.freeze({
    manifest: intersection.left.manifest,
    observedCount: intersection.left.observedCount,
    observedOnly: leftObservedOnly,
    exclusive: null,
  });
  const rightSide: IncompleteDependencyManifestExclusiveSide = Object.freeze({
    manifest: intersection.right.manifest,
    observedCount: intersection.right.observedCount,
    observedOnly: rightObservedOnly,
    exclusive: null,
  });

  return Object.freeze({
    binding,
    evidenceLevel,
    status: 'inconclusive',
    completeness: 'incomplete',
    absenceProven: false,
    shared,
    left: leftSide,
    right: rightSide,
  });
}
