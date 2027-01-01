import { isProxy } from 'node:util/types';
import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import type {
  EvaluationCaseCostObservation,
  EvaluationCasePullRequestMapping,
} from './baseline-cost-evidence.js';
import {
  disciplineCostByPr,
  type DisciplineCostByPrInput,
  type DisciplineCostByPrReport,
} from './discipline-cost-by-pr.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const MAX_ASSIGNMENTS = 32;
const MAX_RUNS = 10_000;
const MAX_CASES_PER_RECEIPT = 32;
const MAX_MAPPINGS = MAX_RUNS * MAX_CASES_PER_RECEIPT;
const MAX_OBSERVATIONS = MAX_RUNS * MAX_CASES_PER_RECEIPT;

export type DisciplineCostDistributionInput = DisciplineCostByPrInput;

export interface DisciplineCostDistributionReviewIdentity {
  readonly evaluationRunId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
}

export interface DisciplineCostDistributionFrequency {
  readonly actualMicros: number;
  readonly reviews: number;
}

export interface DisciplineCostDistributionSummary {
  /** Number of grouped `(evaluationRunId, repository, pullRequestNumber)` reviews in the frequency table. */
  readonly reviews: number;
  /** Number of distinct `(repository, pullRequestNumber)` pairs; reconciles to `costPerPr.pullRequests`. */
  readonly distinctPullRequests: number;
  /** Total observed case review runs across all PR reviews; reconciles to `costPerPr.runs`. */
  readonly observedReviewRuns: number;
  /** Sum of `actualMicros * reviews` across `frequencies`; reconciles to `costPerPr.totalActualMicros`. */
  readonly totalActualMicros: number;
  /** Ascending-sorted frequency table of integer per-review actual costs in ledger micros. */
  readonly frequencies: readonly DisciplineCostDistributionFrequency[];
  /** Highest per-review actual cost in ledger micros and all tied PR review identities. */
  readonly maximum: {
    readonly actualMicros: number;
    readonly pullRequests: readonly DisciplineCostDistributionReviewIdentity[];
  };
}

export type DisciplineCostDistributionGroup = DisciplineCostByPrReport['groups'][number] & {
  readonly costDistribution: DisciplineCostDistributionSummary | null;
  readonly costDistributionStatus: 'measured' | 'not_measured';
};

export interface DisciplineCostDistributionReport {
  readonly version: 1;
  readonly groups: readonly DisciplineCostDistributionGroup[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const caseKey = (runId: string, caseId: string): string => JSON.stringify([runId, caseId]);
const reviewKey = (
  runId: string,
  normalizedRepository: string,
  pullRequestNumber: number,
): string => JSON.stringify([runId, normalizedRepository, pullRequestNumber]);
const pullRequestKey = (normalizedRepository: string, pullRequestNumber: number): string =>
  JSON.stringify([normalizedRepository, pullRequestNumber]);

function groupKey(
  corpus: DisciplineCostByPrReport['groups'][number]['corpus'],
  group: Pick<
    RecordedConfiguration,
    'agent' | 'agentVersion' | 'preset' | 'presetVersion' | 'model' | 'modelVersion'
  >,
  discipline: string,
): string {
  return JSON.stringify([
    corpus.id,
    corpus.revision,
    corpus.digest,
    group.agent,
    group.agentVersion,
    group.preset,
    group.presetVersion,
    group.model,
    group.modelVersion,
    discipline,
  ]);
}

function readOwnDataProperty(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
    throw new Error('Invalid discipline cost distribution input');
  }
  return descriptor.value;
}

function snapshotEntries<T>(value: unknown, maxLength: number): T[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    value.length > maxLength ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid discipline cost distribution input');
  }

  const snapshot: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const entry = readOwnDataProperty(value, String(index));
    evaluationDocumentDigest(entry);
    snapshot.push(JSON.parse(JSON.stringify(entry)) as T);
  }
  return snapshot;
}

function captureInput(input: DisciplineCostDistributionInput): DisciplineCostByPrInput {
  if (!input || typeof input !== 'object' || Array.isArray(input) || isProxy(input)) {
    throw new Error('Invalid discipline cost distribution input');
  }

  const rawCorpus = readOwnDataProperty(input, 'corpus');
  evaluationDocumentDigest(rawCorpus);
  const corpus = JSON.parse(JSON.stringify(rawCorpus)) as DisciplineCostByPrInput['corpus'];

  const assignments = snapshotEntries<DisciplineCostByPrInput['assignments'][number]>(
    readOwnDataProperty(input, 'assignments'),
    MAX_ASSIGNMENTS,
  );
  const runs = snapshotEntries<DisciplineCostByPrInput['runs'][number]>(
    readOwnDataProperty(input, 'runs'),
    MAX_RUNS,
  );
  const mappings = snapshotEntries<EvaluationCasePullRequestMapping>(
    readOwnDataProperty(input, 'mappings'),
    MAX_MAPPINGS,
  );
  const observations = snapshotEntries<EvaluationCaseCostObservation>(
    readOwnDataProperty(input, 'observations'),
    MAX_OBSERVATIONS,
  );

  return { corpus, assignments, runs, mappings, observations };
}

function addSafe(total: number, value: number): number {
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(value) || total < 0 || value < 0) {
    throw new Error('Invalid non-negative integer cost');
  }
  const next = total + value;
  if (!Number.isSafeInteger(next)) {
    throw new Error('Cost total exceeds safe integer range');
  }
  return next;
}

function multiplySafe(value: number, count: number): number {
  if (!Number.isSafeInteger(value) || !Number.isSafeInteger(count) || value < 0 || count < 0) {
    throw new Error('Invalid non-negative integer cost');
  }
  const product = value * count;
  if (!Number.isSafeInteger(product)) {
    throw new Error('Cost total exceeds safe integer range');
  }
  return product;
}

/**
 * Private offline per-discipline distribution of actual cost per PR review.
 *
 * Captures a plain, validated snapshot of the caller-trusted single-tenant input
 * once, delegates receipt, assignment, mapping and observation validation plus
 * summary calculation to {@link disciplineCostByPr} (and through it
 * `baselineCostEvidenceReport`), and adds a frequency table of integer
 * `actualMicros` costs grouped by exact versioned configuration, discipline,
 * evaluation run and normalized repository/PR identity.
 *
 * Performs no I/O, sets no pricing or quality thresholds, and withholds the
 * distribution whenever measurement coverage for a group is incomplete.
 */
export function disciplineCostDistribution(
  input: DisciplineCostDistributionInput,
): DisciplineCostDistributionReport {
  const snapshot = captureInput(input);
  const base = disciplineCostByPr(snapshot);

  const completeGroupKeys = new Set<string>();
  for (const group of base.groups) {
    if (group.costCoverage.complete && group.costPerPr !== null) {
      completeGroupKeys.add(groupKey(group.corpus, group.group, group.discipline));
    }
  }

  const assignmentsByCase = new Map(
    snapshot.assignments.map(({ caseId, discipline }) => [caseId, discipline]),
  );
  const mappingsByCase = new Map(
    snapshot.mappings.map((mapping) => [caseKey(mapping.evaluationRunId, mapping.caseId), mapping]),
  );
  const observationsByCase = new Map(
    snapshot.observations.map((observation) => [
      caseKey(observation.evaluationRunId, observation.caseId),
      observation,
    ]),
  );

  const buckets = new Map<
    string,
    {
      reviews: Map<
        string,
        {
          identity: DisciplineCostDistributionReviewIdentity;
          actualMicros: number;
          observedReviewRuns: number;
        }
      >;
      distinctPullRequests: Set<string>;
    }
  >();

  const seenRuns = new Set<string>();
  for (const run of snapshot.runs) {
    const { receipt, configuration } = run;
    if (seenRuns.has(receipt.runId)) continue;
    seenRuns.add(receipt.runId);
    if (receipt.outcome.status !== 'completed') continue;

    for (const result of receipt.results) {
      const discipline = assignmentsByCase.get(result.caseId);
      if (!discipline) continue;

      const gKey = groupKey(snapshot.corpus, configuration, discipline);
      if (!completeGroupKeys.has(gKey)) continue;

      const cKey = caseKey(receipt.runId, result.caseId);
      const mapping = mappingsByCase.get(cKey);
      const observation = observationsByCase.get(cKey);
      if (!mapping || !observation) continue;

      const normalizedRepository = mapping.repository.trim().toLowerCase();
      const rKey = reviewKey(receipt.runId, normalizedRepository, mapping.pullRequestNumber);
      const pKey = pullRequestKey(normalizedRepository, mapping.pullRequestNumber);

      let bucket = buckets.get(gKey);
      if (!bucket) {
        bucket = { reviews: new Map(), distinctPullRequests: new Set() };
        buckets.set(gKey, bucket);
      }
      bucket.distinctPullRequests.add(pKey);

      let review = bucket.reviews.get(rKey);
      if (!review) {
        review = {
          identity: {
            evaluationRunId: receipt.runId,
            repository: normalizedRepository,
            pullRequestNumber: mapping.pullRequestNumber,
          },
          actualMicros: 0,
          observedReviewRuns: 0,
        };
        bucket.reviews.set(rKey, review);
      }
      review.actualMicros = addSafe(review.actualMicros, observation.actualMicros);
      review.observedReviewRuns = addSafe(review.observedReviewRuns, 1);
    }
  }

  const groups: DisciplineCostDistributionGroup[] = base.groups.map((baseGroup) => {
    const gKey = groupKey(baseGroup.corpus, baseGroup.group, baseGroup.discipline);
    if (!baseGroup.costCoverage.complete || baseGroup.costPerPr === null) {
      return Object.freeze({
        ...baseGroup,
        costDistribution: null,
        costDistributionStatus: 'not_measured' as const,
      });
    }

    const bucket = buckets.get(gKey);
    const rows = bucket ? [...bucket.reviews.values()] : [];
    if (!bucket || rows.length === 0) {
      throw new Error('Cost distribution failed to reconcile with summary');
    }

    const frequencyMap = new Map<number, number>();
    let maximumActualMicros = -1;
    let observedReviewRuns = 0;
    let rowTotalActualMicros = 0;

    for (const row of rows) {
      frequencyMap.set(row.actualMicros, addSafe(frequencyMap.get(row.actualMicros) ?? 0, 1));
      if (row.actualMicros > maximumActualMicros) {
        maximumActualMicros = row.actualMicros;
      }
      observedReviewRuns = addSafe(observedReviewRuns, row.observedReviewRuns);
      rowTotalActualMicros = addSafe(rowTotalActualMicros, row.actualMicros);
    }

    const sortedFrequencies = [...frequencyMap.entries()].sort(([a], [b]) => a - b);
    let frequencyReviewCount = 0;
    let frequencyTotalActualMicros = 0;
    for (const [actualMicros, reviews] of sortedFrequencies) {
      frequencyReviewCount = addSafe(frequencyReviewCount, reviews);
      frequencyTotalActualMicros = addSafe(
        frequencyTotalActualMicros,
        multiplySafe(actualMicros, reviews),
      );
    }

    const distinctPullRequests = bucket.distinctPullRequests.size;
    if (
      frequencyReviewCount !== rows.length ||
      observedReviewRuns !== baseGroup.costPerPr.runs ||
      observedReviewRuns !== baseGroup.costCoverage.observedCases ||
      distinctPullRequests !== baseGroup.costPerPr.pullRequests ||
      !Number.isSafeInteger(baseGroup.costPerPr.totalActualMicros) ||
      rowTotalActualMicros !== baseGroup.costPerPr.totalActualMicros ||
      frequencyTotalActualMicros !== baseGroup.costPerPr.totalActualMicros
    ) {
      throw new Error('Cost distribution failed to reconcile with summary');
    }

    const maxPullRequests = rows
      .filter((row) => row.actualMicros === maximumActualMicros)
      .map((row) => row.identity)
      .sort(
        (a, b) =>
          cmp(a.evaluationRunId, b.evaluationRunId) ||
          cmp(a.repository, b.repository) ||
          a.pullRequestNumber - b.pullRequestNumber,
      )
      .map((identity) => Object.freeze({ ...identity }));

    const costDistribution: DisciplineCostDistributionSummary = Object.freeze({
      reviews: rows.length,
      distinctPullRequests,
      observedReviewRuns,
      totalActualMicros: frequencyTotalActualMicros,
      frequencies: Object.freeze(
        sortedFrequencies.map(([actualMicros, reviews]) =>
          Object.freeze({ actualMicros, reviews }),
        ),
      ),
      maximum: Object.freeze({
        actualMicros: maximumActualMicros,
        pullRequests: Object.freeze(maxPullRequests),
      }),
    });

    return Object.freeze({
      ...baseGroup,
      costDistribution,
      costDistributionStatus: 'measured' as const,
    });
  });

  return Object.freeze({
    version: 1,
    groups: Object.freeze(groups),
  });
}
