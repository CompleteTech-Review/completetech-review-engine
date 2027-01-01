import {
  buildCostPerPullRequestReport,
  CostPerPullRequestEntrySchema,
  type CostPerPullRequestPresetSummary,
} from '@ctr/core';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { isProxy } from 'node:util/types';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

export interface EvaluationCasePullRequestMapping {
  /** Evaluation receipt that independently identifies the completed case. */
  readonly evaluationRunId: string;
  readonly caseId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  /** Must exactly match the trusted evaluation configuration's preset. */
  readonly preset: string;
}

export interface EvaluationCaseCostObservation {
  /** Completed evaluation receipt and case to which this trusted observation belongs. */
  readonly evaluationRunId: string;
  readonly caseId: string;
  /** Distinct review-run identity, passed to the core calculator. */
  readonly reviewRunId: string;
  readonly completedAt: string;
  readonly actualMicros: number;
  readonly committedMicros?: number;
  readonly reservedMicros?: number;
}

export interface BaselineCostEvidenceInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly observations: readonly EvaluationCaseCostObservation[];
}

export interface BaselineCostEvidenceReport {
  readonly version: 1;
  readonly groups: Array<
    Omit<GroupedReceiptReport['groups'][number], 'costPerPr' | 'costPerPrStatus'> & {
      costCoverage: {
        completedCases: number;
        mappedCases: number;
        observedCases: number;
        complete: boolean;
      };
      costPerPr: CostPerPullRequestPresetSummary | null;
      costPerPrStatus: 'measured' | 'not_measured';
    }
  >;
}

const identity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const groupIdentity = (corpusDigest: string, configuration: GroupedReceiptInput['configuration']) =>
  JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);

/** Validate each row before JSON conversion can normalize it. */
function snapshotRows<T>(rows: readonly T[]): T[] {
  if (!Array.isArray(rows) || isProxy(rows) || rows.length > 10_000)
    throw new Error('Invalid baseline cost evidence rows');
  const ownKeys = Reflect.ownKeys(rows);
  const keys = Object.keys(rows);
  if (
    ownKeys.length !== rows.length + 1 ||
    keys.length !== rows.length ||
    keys.some((key, index) => key !== String(index))
  )
    throw new Error('Invalid baseline cost evidence rows');

  return keys.map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(rows, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
      throw new Error('Invalid baseline cost evidence row');
    evaluationDocumentDigest(descriptor.value);
    return JSON.parse(JSON.stringify(descriptor.value)) as T;
  });
}

function capturedInputRows(input: BaselineCostEvidenceInput): {
  evaluations: GroupedReceiptInput[];
  mappings: EvaluationCasePullRequestMapping[];
  observations: EvaluationCaseCostObservation[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input) || isProxy(input))
    throw new Error('Invalid baseline cost evidence input');
  const read = (key: keyof BaselineCostEvidenceInput): readonly unknown[] => {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !('value' in descriptor) || !Array.isArray(descriptor.value))
      throw new Error('Invalid baseline cost evidence input');
    return descriptor.value;
  };
  return {
    evaluations: snapshotRows(read('evaluations')) as GroupedReceiptInput[],
    mappings: snapshotRows(read('mappings')) as EvaluationCasePullRequestMapping[],
    observations: snapshotRows(read('observations')) as EvaluationCaseCostObservation[],
  };
}

/**
 * Add cost evidence to the offline grouped receipt report. Both the mapping and
 * cost observations are caller-trusted, same-tenant inputs; this function does
 * not authenticate them or access a provider, database, or network.
 */
export function baselineCostEvidenceReport(
  input: BaselineCostEvidenceInput,
): BaselineCostEvidenceReport {
  const {
    evaluations,
    mappings: mappingSnapshot,
    observations: observationSnapshot,
  } = capturedInputRows(input);

  const precision = groupedReceiptReport(evaluations);
  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, GroupedReceiptInput['configuration']>();
  for (const { receipt, configuration } of evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    configurations.set(receipt.runId, configuration);
  }

  const completedCases = new Set<string>();
  const groupKeysByRun = new Map<string, string>();
  const coverageByGroup = new Map<string, { expected: number; mapped: number; observed: number }>();
  for (const group of precision.groups) {
    coverageByGroup.set(groupIdentity(group.corpusDigest, group.configuration), {
      expected: 0,
      mapped: 0,
      observed: 0,
    });
  }
  for (const [runId, receipt] of runs) {
    const configuration = configurations.get(runId);
    if (!configuration) continue;
    const groupKey = groupIdentity(receipt.corpusDigest, configuration);
    groupKeysByRun.set(runId, groupKey);
    const coverage = coverageByGroup.get(groupKey);
    if (receipt.outcome.status === 'completed') {
      for (const result of receipt.results) {
        completedCases.add(identity(runId, result.caseId));
        if (coverage) coverage.expected++;
      }
    }
  }

  const mappings = new Map<string, EvaluationCasePullRequestMapping>();
  for (const mapping of mappingSnapshot) {
    const key = identity(mapping.evaluationRunId, mapping.caseId);
    const receipt = runs.get(mapping.evaluationRunId);
    const configuration = configurations.get(mapping.evaluationRunId);
    if (
      !receipt ||
      receipt.outcome.status !== 'completed' ||
      !completedCases.has(key) ||
      mappings.has(key) ||
      typeof mapping.repository !== 'string' ||
      !mapping.repository.trim() ||
      !Number.isSafeInteger(mapping.pullRequestNumber) ||
      mapping.pullRequestNumber < 1 ||
      mapping.preset !== configuration?.preset
    )
      throw new Error('Invalid evaluation case pull-request mapping');
    mappings.set(key, mapping);
    const coverage = coverageByGroup.get(groupKeysByRun.get(mapping.evaluationRunId)!);
    if (coverage) coverage.mapped++;
  }

  const observedCases = new Set<string>();
  const seenReviewRuns = new Set<string>();
  const costEntriesByGroup = new Map<
    string,
    Parameters<typeof buildCostPerPullRequestReport>[0][number][]
  >();
  for (const key of coverageByGroup.keys()) costEntriesByGroup.set(key, []);

  for (const observation of observationSnapshot) {
    const key = identity(observation.evaluationRunId, observation.caseId);
    const mapping = mappings.get(key);
    const groupKey = groupKeysByRun.get(observation.evaluationRunId);
    const reviewRunId =
      typeof observation.reviewRunId === 'string' ? observation.reviewRunId.trim() : '';
    if (
      !mapping ||
      !groupKey ||
      !reviewRunId ||
      seenReviewRuns.has(reviewRunId) ||
      observedCases.has(key)
    )
      throw new Error('Invalid or duplicate cost observation identity');
    seenReviewRuns.add(reviewRunId);
    observedCases.add(key);
    const coverage = coverageByGroup.get(groupKey);
    if (coverage) coverage.observed++;
    const costEntry = CostPerPullRequestEntrySchema.parse({
      reviewRunId,
      repository: mapping.repository,
      pullRequestNumber: mapping.pullRequestNumber,
      preset: mapping.preset,
      completedAt: observation.completedAt,
      actualMicros: observation.actualMicros,
      ...(observation.committedMicros === undefined
        ? {}
        : { committedMicros: observation.committedMicros }),
      ...(observation.reservedMicros === undefined
        ? {}
        : { reservedMicros: observation.reservedMicros }),
    });
    costEntriesByGroup.get(groupKey)!.push(costEntry);
  }

  return {
    version: 1,
    groups: precision.groups.map((group) => {
      const groupKey = groupIdentity(group.corpusDigest, group.configuration);
      const coverage = coverageByGroup.get(groupKey) ?? { expected: 0, mapped: 0, observed: 0 };
      const { expected, mapped, observed } = coverage;
      const complete = expected > 0 && mapped === expected && observed === expected;
      const costReport = complete
        ? buildCostPerPullRequestReport(costEntriesByGroup.get(groupKey) ?? [])
        : null;
      return {
        ...group,
        costCoverage: {
          completedCases: expected,
          mappedCases: mapped,
          observedCases: observed,
          complete,
        },
        costPerPr:
          costReport?.byPreset.find((summary) => summary.preset === group.configuration.preset) ??
          null,
        costPerPrStatus: costReport ? ('measured' as const) : ('not_measured' as const),
      };
    }),
  };
}
