import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { isProxy } from 'node:util/types';
import type {
  EvaluationCaseCostObservation,
  EvaluationCasePullRequestMapping,
} from './baseline-cost-evidence.js';
import type { DisciplineCaseAssignment } from './discipline-corpus-metrics.js';
import { disciplineCostByPr } from './discipline-cost-by-pr.js';
import { disciplineFirstReview } from './discipline-first-review.js';
import type { DisciplineReceiptsInput } from './discipline-receipts.js';
import type {
  SyntheticReviewAdmission,
  VerifiedReviewPublication,
} from './first-review-preset-evidence.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface DisciplineMeasurementCoverageInput {
  readonly corpus: DisciplineReceiptsInput['corpus'];
  readonly assignments: readonly DisciplineCaseAssignment[];
  readonly runs: DisciplineReceiptsInput['runs'];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly observations: readonly EvaluationCaseCostObservation[];
  readonly admissions: readonly SyntheticReviewAdmission[];
  readonly publications: readonly VerifiedReviewPublication[];
  readonly asOfMs: number;
  readonly deadlineMs: number;
}

export interface DisciplinePullRequestMeasurement {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly completedCases: number;
  readonly observedCostCases: number;
  readonly costMeasured: boolean;
  readonly firstReviewMeasured: boolean;
}

export interface DisciplineMeasurementCoverageGroup {
  readonly corpus: DisciplineReceiptsInput['corpus'];
  readonly configuration: RecordedConfiguration;
  readonly discipline: string;
  readonly completedRuns: number;
  readonly incompleteRunCount: number;
  readonly incompleteRuns: readonly { readonly runId: string; readonly status: string }[];
  readonly pullRequests: {
    readonly both: number;
    readonly costOnly: number;
    readonly firstReviewOnly: number;
    readonly neither: number;
  };
  readonly costCoverage: {
    readonly completedCases: number;
    readonly mappedCases: number;
    readonly observedCases: number;
    readonly complete: boolean;
  };
  readonly costPerPrStatus: 'measured' | 'not_measured';
  readonly missingMappingCount: number;
  readonly unresolvedMappingCount: number;
  readonly configurationDigests: readonly string[];
  readonly pullRequestMeasurements: readonly DisciplinePullRequestMeasurement[];
}

export interface DisciplineMeasurementCoverageReport {
  readonly version: 1;
  readonly corpus: DisciplineReceiptsInput['corpus'];
  readonly incompleteRunCount: number;
  readonly incompleteRuns: readonly { readonly runId: string; readonly status: string }[];
  readonly groups: readonly DisciplineMeasurementCoverageGroup[];
}

const INPUT_KEYS = [
  'corpus',
  'assignments',
  'runs',
  'mappings',
  'observations',
  'admissions',
  'publications',
  'asOfMs',
  'deadlineMs',
] as const;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const caseKey = (runId: string, caseId: string): string => JSON.stringify([runId, caseId]);
const prKey = (repository: string, pullRequestNumber: number): string =>
  JSON.stringify([repository, pullRequestNumber]);

function groupKey(
  corpusDigest: string,
  configuration: Pick<
    RecordedConfiguration,
    'agent' | 'agentVersion' | 'preset' | 'presetVersion' | 'model' | 'modelVersion'
  >,
  discipline: string,
): string {
  return JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
    discipline,
  ]);
}

function assertPlainObject(value: unknown): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    isProxy(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error('Invalid discipline measurement coverage input');
  }
}

function snapshotValue<T>(value: unknown): T {
  evaluationDocumentDigest(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

function snapshotRows<T>(value: unknown): T[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    value.length > 10000 ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid discipline measurement coverage input');
  }
  return value.map((_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error('Invalid discipline measurement coverage input');
    }
    return snapshotValue<T>(descriptor.value);
  });
}

/**
 * Internal offline report comparing actual cost and verified first-review coverage
 * per distinct mapped repository and pull request within each exact versioned
 * agent, preset, model, and discipline group over one trusted corpus.
 */
export function disciplineMeasurementCoverage(
  input: DisciplineMeasurementCoverageInput,
): DisciplineMeasurementCoverageReport {
  assertPlainObject(input);
  if (
    Object.keys(input).length !== INPUT_KEYS.length ||
    Object.keys(input).some((key) => !INPUT_KEYS.includes(key as (typeof INPUT_KEYS)[number])) ||
    Object.getOwnPropertyNames(input).length !== INPUT_KEYS.length ||
    Reflect.ownKeys(input).some((key) => typeof key !== 'string') ||
    INPUT_KEYS.some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      return !descriptor || !descriptor.enumerable || !('value' in descriptor);
    }) ||
    !Number.isSafeInteger(input.asOfMs) ||
    input.asOfMs < 0 ||
    !Number.isSafeInteger(input.deadlineMs) ||
    input.deadlineMs < 0
  ) {
    throw new Error('Invalid discipline measurement coverage input');
  }

  const corpus = snapshotValue<DisciplineReceiptsInput['corpus']>(input.corpus);
  const assignments = snapshotRows<DisciplineCaseAssignment>(input.assignments);
  const runs = snapshotRows<DisciplineReceiptsInput['runs'][number]>(input.runs);
  const mappings = snapshotRows<EvaluationCasePullRequestMapping>(input.mappings);
  const observations = snapshotRows<EvaluationCaseCostObservation>(input.observations);
  const admissions = snapshotRows<SyntheticReviewAdmission>(input.admissions);
  const publications = snapshotRows<VerifiedReviewPublication>(input.publications);

  // Run disciplineCostByPr first so corpus identity, single assignment per case,
  // receipt integrity, mappings, and cost observations are validated before
  // invoking disciplineFirstReview.
  const costReport = disciplineCostByPr({
    corpus,
    assignments,
    runs,
    mappings,
    observations,
  });

  const firstReviewReport = disciplineFirstReview({
    receipts: runs,
    assignments,
    mappings,
    admissions,
    publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
  });

  const assignmentsByCase = new Map(
    assignments.map(({ caseId, discipline }) => [caseId, discipline]),
  );
  const observedCaseKeys = new Set(
    observations.map((observation) => caseKey(observation.evaluationRunId, observation.caseId)),
  );
  const runById = new Map<string, DisciplineReceiptsInput['runs'][number]>();
  const incompleteRunsMap = new Map<string, { runId: string; status: string }>();
  for (const run of runs) {
    if (runById.has(run.receipt.runId)) continue;
    runById.set(run.receipt.runId, run);
    if (run.receipt.outcome.status !== 'completed') {
      incompleteRunsMap.set(run.receipt.runId, {
        runId: run.receipt.runId,
        status: run.receipt.outcome.status,
      });
    }
  }

  const prCountsByGroup = new Map<
    string,
    Map<
      string,
      {
        repository: string;
        pullRequestNumber: number;
        completedCases: number;
        observedCostCases: number;
      }
    >
  >();
  for (const mapping of mappings) {
    const run = runById.get(mapping.evaluationRunId);
    if (!run || run.receipt.outcome.status !== 'completed') continue;
    const discipline = assignmentsByCase.get(mapping.caseId);
    if (!discipline) continue;
    const gKey = groupKey(run.receipt.corpusDigest, run.configuration, discipline);
    let prMap = prCountsByGroup.get(gKey);
    if (!prMap) {
      prMap = new Map();
      prCountsByGroup.set(gKey, prMap);
    }
    const pKey = prKey(mapping.repository, mapping.pullRequestNumber);
    let bucket = prMap.get(pKey);
    if (!bucket) {
      bucket = {
        repository: mapping.repository,
        pullRequestNumber: mapping.pullRequestNumber,
        completedCases: 0,
        observedCostCases: 0,
      };
      prMap.set(pKey, bucket);
    }
    bucket.completedCases++;
    if (observedCaseKeys.has(caseKey(mapping.evaluationRunId, mapping.caseId))) {
      bucket.observedCostCases++;
    }
  }

  const reviewByGroup = new Map(
    firstReviewReport.groups.map((group) => [
      groupKey(group.corpusDigest, group.configuration, group.discipline),
      group,
    ]),
  );

  const groups: DisciplineMeasurementCoverageGroup[] = costReport.groups.map((costGroup) => {
    const gKey = groupKey(costGroup.corpus.digest, costGroup.group, costGroup.discipline);
    const reviewGroup = reviewByGroup.get(gKey);
    if (costGroup.completedRuns > 0 && !reviewGroup) {
      throw new Error('Inconsistent discipline measurement coverage groups');
    }

    const prMap = prCountsByGroup.get(gKey) ?? new Map();
    const latencyPrs = new Set(
      (reviewGroup?.pullRequestLatency ?? [])
        .filter((row) => row.observedCases > 0)
        .map((row) => prKey(row.repository, row.pullRequestNumber)),
    );

    // Cross-check that every mapped PR reported by disciplineFirstReview is in
    // the same mapped PR universe for this group and discipline.
    for (const row of reviewGroup?.pullRequestLatency ?? []) {
      const pKey = prKey(row.repository, row.pullRequestNumber);
      if (!prMap.has(pKey)) {
        throw new Error('Inconsistent discipline pull request coverage');
      }
    }

    const pullRequestMeasurements: DisciplinePullRequestMeasurement[] = [...prMap.entries()]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([pKey, bucket]) =>
        Object.freeze({
          repository: bucket.repository,
          pullRequestNumber: bucket.pullRequestNumber,
          completedCases: bucket.completedCases,
          observedCostCases: bucket.observedCostCases,
          costMeasured:
            bucket.completedCases > 0 && bucket.observedCostCases === bucket.completedCases,
          firstReviewMeasured: latencyPrs.has(pKey),
        }),
      );

    let both = 0;
    let costOnly = 0;
    let firstReviewOnly = 0;
    let neither = 0;
    for (const pr of pullRequestMeasurements) {
      if (pr.costMeasured && pr.firstReviewMeasured) both++;
      else if (pr.costMeasured) costOnly++;
      else if (pr.firstReviewMeasured) firstReviewOnly++;
      else neither++;
    }

    const configuration: RecordedConfiguration = reviewGroup
      ? reviewGroup.configuration
      : {
          mode: 'recorded-reference-v1',
          agent: costGroup.group.agent,
          agentVersion: costGroup.group.agentVersion,
          preset: costGroup.group.preset,
          presetVersion: costGroup.group.presetVersion,
          model: costGroup.group.model,
          modelVersion: costGroup.group.modelVersion,
          perCaseTimeoutMs:
            runs.find((run) =>
              costGroup.incompleteRuns.some((item) => item.runId === run.receipt.runId),
            )?.configuration.perCaseTimeoutMs ?? 0,
          totalTimeoutMs:
            runs.find((run) =>
              costGroup.incompleteRuns.some((item) => item.runId === run.receipt.runId),
            )?.configuration.totalTimeoutMs ?? 0,
        };

    return Object.freeze({
      corpus: Object.freeze({ ...costGroup.corpus }),
      configuration: Object.freeze({ ...configuration }),
      discipline: costGroup.discipline,
      completedRuns: costGroup.completedRuns,
      incompleteRunCount: costGroup.incompleteRuns.length,
      incompleteRuns: Object.freeze(
        costGroup.incompleteRuns.map((item) => Object.freeze({ ...item })),
      ),
      pullRequests: Object.freeze({
        both,
        costOnly,
        firstReviewOnly,
        neither,
      }),
      costCoverage: Object.freeze({ ...costGroup.costCoverage }),
      costPerPrStatus: costGroup.costPerPrStatus,
      missingMappingCount: reviewGroup?.missingMappingCount ?? 0,
      unresolvedMappingCount: reviewGroup?.unresolvedMappingCount ?? 0,
      configurationDigests: Object.freeze([...costGroup.configurationDigests]),
      pullRequestMeasurements: Object.freeze(pullRequestMeasurements),
    });
  });

  groups.sort(
    (a, b) =>
      compareStrings(a.corpus.digest, b.corpus.digest) ||
      compareStrings(a.configuration.agent, b.configuration.agent) ||
      compareStrings(a.configuration.agentVersion, b.configuration.agentVersion) ||
      compareStrings(a.configuration.preset, b.configuration.preset) ||
      compareStrings(a.configuration.presetVersion, b.configuration.presetVersion) ||
      compareStrings(a.configuration.model, b.configuration.model) ||
      compareStrings(a.configuration.modelVersion, b.configuration.modelVersion) ||
      compareStrings(a.discipline, b.discipline),
  );

  const incompleteRuns = Object.freeze(
    [...incompleteRunsMap.values()]
      .sort((a, b) => compareStrings(a.runId, b.runId))
      .map((item) => Object.freeze(item)),
  );

  return Object.freeze({
    version: 1,
    corpus: Object.freeze({ ...corpus }),
    incompleteRunCount: incompleteRuns.length,
    incompleteRuns,
    groups: Object.freeze(groups),
  });
}
