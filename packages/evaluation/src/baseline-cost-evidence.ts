import {
  buildCostPerPullRequestReport,
  CostPerPullRequestEntrySchema,
  type CostPerPullRequestPresetSummary,
} from '@ctr/core';
import type { EvaluationReceipt } from '@ctr/db';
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

/**
 * Add cost evidence to the offline grouped receipt report. Both the mapping and
 * cost observations are caller-trusted, same-tenant inputs; this function does
 * not authenticate them or access a provider, database, or network.
 */
export function baselineCostEvidenceReport(
  input: BaselineCostEvidenceInput,
): BaselineCostEvidenceReport {
  if (
    !input ||
    !Array.isArray(input.evaluations) ||
    !Array.isArray(input.mappings) ||
    !Array.isArray(input.observations)
  )
    throw new Error('Invalid baseline cost evidence input');

  const precision = groupedReceiptReport(input.evaluations);
  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, GroupedReceiptInput['configuration']>();
  for (const { receipt, configuration } of input.evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    configurations.set(receipt.runId, configuration);
  }

  const completedCases = new Set<string>();
  for (const [runId, receipt] of runs) {
    if (receipt.outcome.status === 'completed') {
      for (const result of receipt.results) completedCases.add(identity(runId, result.caseId));
    }
  }

  const mappings = new Map<string, EvaluationCasePullRequestMapping>();
  for (const raw of input.mappings) {
    const mapping = JSON.parse(JSON.stringify(raw)) as EvaluationCasePullRequestMapping;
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
  }

  const observedCases = new Set<string>();
  const seenReviewRuns = new Set<string>();
  const costEntriesByGroup = new Map<
    string,
    Parameters<typeof buildCostPerPullRequestReport>[0][number][]
  >();
  const groupKeyByRun = new Map<string, string>();
  for (const group of precision.groups) {
    const key = JSON.stringify([
      group.corpusDigest,
      group.configuration.agent,
      group.configuration.agentVersion,
      group.configuration.preset,
      group.configuration.presetVersion,
      group.configuration.model,
      group.configuration.modelVersion,
    ]);
    for (const [runId, receipt] of runs) {
      if (
        receipt.corpusDigest === group.corpusDigest &&
        configurations.get(runId)?.agent === group.configuration.agent &&
        configurations.get(runId)?.agentVersion === group.configuration.agentVersion &&
        configurations.get(runId)?.preset === group.configuration.preset &&
        configurations.get(runId)?.presetVersion === group.configuration.presetVersion &&
        configurations.get(runId)?.model === group.configuration.model &&
        configurations.get(runId)?.modelVersion === group.configuration.modelVersion
      )
        groupKeyByRun.set(runId, key);
    }
    costEntriesByGroup.set(key, []);
  }

  for (const raw of input.observations) {
    const observation = JSON.parse(JSON.stringify(raw)) as EvaluationCaseCostObservation;
    const key = identity(observation.evaluationRunId, observation.caseId);
    const mapping = mappings.get(key);
    const groupKey = groupKeyByRun.get(observation.evaluationRunId);
    if (
      !mapping ||
      !groupKey ||
      seenReviewRuns.has(observation.reviewRunId) ||
      observedCases.has(key) ||
      typeof observation.reviewRunId !== 'string' ||
      !observation.reviewRunId.trim()
    )
      throw new Error('Invalid or duplicate cost observation identity');
    seenReviewRuns.add(observation.reviewRunId);
    observedCases.add(key);
    const costEntry = CostPerPullRequestEntrySchema.parse({
      reviewRunId: observation.reviewRunId,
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
      const groupKey = JSON.stringify([
        group.corpusDigest,
        group.configuration.agent,
        group.configuration.agentVersion,
        group.configuration.preset,
        group.configuration.presetVersion,
        group.configuration.model,
        group.configuration.modelVersion,
      ]);
      const groupRuns = [...runs].filter(
        ([runId, receipt]) =>
          groupKeyByRun.get(runId) === groupKey && receipt.outcome.status === 'completed',
      );
      const groupRunIds = new Set(groupRuns.map(([runId]) => runId));
      const expected = groupRuns.reduce((count, [, receipt]) => count + receipt.results.length, 0);
      const mapped = [...mappings.values()].filter((item) =>
        groupRunIds.has(item.evaluationRunId),
      ).length;
      const observed = [...observedCases].filter((key) =>
        groupRunIds.has(JSON.parse(key)[0] as string),
      ).length;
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
