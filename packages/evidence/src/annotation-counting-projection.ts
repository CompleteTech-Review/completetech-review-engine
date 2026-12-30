import {
  reconcileCheckAnnotations,
  type CheckAnnotationSnapshot,
  type ReconciledCheckAnnotations,
} from './check-annotation-ingestion.js';
import type { NormalizedSarifResult } from './sarif.js';

export interface CountedCheckAnnotation {
  readonly appId: number;
  readonly checkRunId: number;
  /** Original index in the normalized check-run result list. */
  readonly resultIndex: number;
  readonly result: NormalizedSarifResult;
  readonly evidenceLevel: 'static_tool';
}

export interface UncertainCheckAnnotation {
  readonly appId: number;
  readonly checkRunId: number;
  readonly resultIndex: number;
  readonly result: NormalizedSarifResult;
  readonly reason: 'overlap_or_rule_identity_unresolved';
}

export interface AnnotationCountingProjection {
  readonly status: 'complete';
  readonly count: number;
  readonly counted: readonly CountedCheckAnnotation[];
  readonly uncertain: readonly UncertainCheckAnnotation[];
}

/**
 * Projects a complete caller-trusted snapshot through the real reconciler.
 * Incomplete or mismatched snapshots throw; unresolved rows are visible but
 * never included in count. This does not establish provenance or make policy decisions.
 */
export function projectCheckAnnotationCounts(
  snapshot: CheckAnnotationSnapshot,
): AnnotationCountingProjection {
  const reconciled = reconcileCheckAnnotations(snapshot);
  const counted: CountedCheckAnnotation[] = [];
  const uncertain: UncertainCheckAnnotation[] = [];
  for (const run of reconciled) {
    appendRunRows(run, counted, uncertain);
  }
  return Object.freeze({
    status: 'complete',
    count: counted.length,
    counted: Object.freeze(counted),
    uncertain: Object.freeze(uncertain),
  });
}

function appendRunRows(
  run: ReconciledCheckAnnotations,
  counted: CountedCheckAnnotation[],
  uncertain: UncertainCheckAnnotation[],
): void {
  for (const resultIndex of run.countable) {
    counted.push(
      Object.freeze({
        appId: run.checkRun.appId,
        checkRunId: run.checkRun.checkRunId,
        resultIndex,
        result: run.evidence.results[resultIndex]!,
        evidenceLevel: 'static_tool',
      }),
    );
  }
  for (const resultIndex of run.unresolved) {
    uncertain.push(
      Object.freeze({
        appId: run.checkRun.appId,
        checkRunId: run.checkRun.checkRunId,
        resultIndex,
        result: run.evidence.results[resultIndex]!,
        reason: 'overlap_or_rule_identity_unresolved',
      }),
    );
  }
}
