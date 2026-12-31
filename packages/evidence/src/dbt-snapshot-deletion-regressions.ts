import {
  DBT_SNAPSHOT_DELETION_COVERAGE_VERSION,
  reviewDbtSnapshotDeletionCoverage,
  type DbtSnapshotDeletionCoverageInput,
  type DbtSnapshotDeletionStatus,
  type DbtSnapshotDeletionSource,
} from './dbt-snapshot-deletion-coverage.js';

export const DBT_SNAPSHOT_DELETION_REGRESSIONS_VERSION = '1.0.0';

export interface DbtSnapshotDeletionRegressionRevision {
  readonly evidenceComplete: boolean;
  readonly observations: DbtSnapshotDeletionCoverageInput['observations'];
}

export interface DbtSnapshotDeletionRegressionInput {
  readonly requirements: DbtSnapshotDeletionCoverageInput['requirements'];
  readonly base: DbtSnapshotDeletionRegressionRevision;
  readonly head: DbtSnapshotDeletionRegressionRevision;
}

export type DbtSnapshotDeletionRegressionKind =
  'current-only' | 'missing-path' | 'no-current-coverage';

export type DbtSnapshotDeletionTransitionClassification =
  | 'regression'
  | 'preserved'
  | 'pre-existing-gap'
  | 'conflicting-observations'
  | 'missing-information';

export interface DbtSnapshotDeletionTransition {
  readonly unique_id: string;
  readonly baseStatus: DbtSnapshotDeletionStatus;
  readonly headStatus: DbtSnapshotDeletionStatus;
  readonly classification: DbtSnapshotDeletionTransitionClassification;
  readonly basePaths: readonly string[];
  readonly headPaths: readonly string[];
  readonly baseSources: readonly DbtSnapshotDeletionSource[];
  readonly headSources: readonly DbtSnapshotDeletionSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface DbtSnapshotDeletionRegression extends DbtSnapshotDeletionTransition {
  readonly kind: DbtSnapshotDeletionRegressionKind;
  readonly baseStatus: 'covered';
  readonly classification: 'regression';
}

export interface DbtSnapshotDeletionRegressionsReport {
  readonly version: typeof DBT_SNAPSHOT_DELETION_REGRESSIONS_VERSION;
  readonly coverageEvaluatorVersion: typeof DBT_SNAPSHOT_DELETION_COVERAGE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly baseCoverage: ReturnType<typeof reviewDbtSnapshotDeletionCoverage>;
  readonly headCoverage: ReturnType<typeof reviewDbtSnapshotDeletionCoverage>;
  readonly transitions: readonly DbtSnapshotDeletionTransition[];
  readonly regressions: readonly DbtSnapshotDeletionRegression[];
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const uncertain = new Set<DbtSnapshotDeletionStatus>([
  'conflicting-records',
  'unknown-evidence',
  'unknown-history',
]);

/** Compare one shared explicit set of snapshot IDs using the authoritative coverage evaluator per revision. */
export function reviewDbtSnapshotDeletionRegressions(
  input: DbtSnapshotDeletionRegressionInput,
): DbtSnapshotDeletionRegressionsReport {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !input.base || !input.head) {
    throw new Error('invalid normalized input');
  }

  const baseCoverage = reviewDbtSnapshotDeletionCoverage({
    evidenceComplete: input.base.evidenceComplete,
    requirements: input.requirements,
    observations: input.base.observations,
  });
  const headCoverage = reviewDbtSnapshotDeletionCoverage({
    evidenceComplete: input.head.evidenceComplete,
    requirements: input.requirements,
    observations: input.head.observations,
  });
  const headById = new Map(
    headCoverage.assessments.map((assessment) => [assessment.unique_id, assessment]),
  );
  const transitions: DbtSnapshotDeletionTransition[] = [];
  const regressions: DbtSnapshotDeletionRegression[] = [];

  for (const baseAssessment of baseCoverage.assessments) {
    const headAssessment = headById.get(baseAssessment.unique_id)!;
    const regressiveKind: DbtSnapshotDeletionRegressionKind | undefined =
      baseAssessment.status === 'covered' &&
      (headAssessment.status === 'current-only' ||
        headAssessment.status === 'missing-path' ||
        headAssessment.status === 'no-current-coverage')
        ? headAssessment.status
        : undefined;
    const classification: DbtSnapshotDeletionTransitionClassification = regressiveKind
      ? 'regression'
      : uncertain.has(baseAssessment.status) || uncertain.has(headAssessment.status)
        ? baseAssessment.status === 'conflicting-records' ||
          headAssessment.status === 'conflicting-records'
          ? 'conflicting-observations'
          : 'missing-information'
        : baseAssessment.status === 'covered' && headAssessment.status === 'covered'
          ? 'preserved'
          : baseAssessment.status === 'covered'
            ? 'regression'
            : 'pre-existing-gap';
    const transition: DbtSnapshotDeletionTransition = {
      unique_id: baseAssessment.unique_id,
      baseStatus: baseAssessment.status,
      headStatus: headAssessment.status,
      classification,
      basePaths: [...baseAssessment.paths],
      headPaths: [...headAssessment.paths],
      baseSources: [...baseAssessment.sources],
      headSources: [...headAssessment.sources],
      evidenceLevel: 'model_inferred',
    };
    transitions.push(transition);
    if (regressiveKind) {
      regressions.push({
        ...transition,
        kind: regressiveKind,
        baseStatus: 'covered',
        classification: 'regression',
      });
    }
  }

  transitions.sort((a, b) => compareText(a.unique_id, b.unique_id));
  regressions.sort((a, b) => compareText(a.unique_id, b.unique_id));
  return {
    version: DBT_SNAPSHOT_DELETION_REGRESSIONS_VERSION,
    coverageEvaluatorVersion: DBT_SNAPSHOT_DELETION_COVERAGE_VERSION,
    evidenceLevel: 'model_inferred',
    baseCoverage,
    headCoverage,
    transitions,
    regressions,
  };
}
