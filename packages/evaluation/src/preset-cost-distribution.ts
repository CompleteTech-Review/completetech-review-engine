import { evaluationDocumentDigest } from '@ctr/db';
import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
  type BaselineCostEvidenceReport,
} from './baseline-cost-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface CostRunPartition {
  readonly pullRequests: number;
  readonly runs: number;
  readonly actualMicros: number;
  readonly averageActualMicrosPerPr: number;
}

export interface PresetCostDistribution {
  readonly singleRun: CostRunPartition;
  readonly multipleRun: CostRunPartition;
  readonly reconciliation: {
    readonly pullRequests: number;
    readonly runs: number;
    readonly actualMicros: number;
  };
}

export interface PresetCostDistributionReport {
  readonly version: 1;
  readonly groups: Array<
    BaselineCostEvidenceReport['groups'][number] & {
      costDistribution: PresetCostDistribution | null;
      costDistributionStatus: 'measured' | 'unavailable';
    }
  >;
}

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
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
const pullRequestIdentity = (repository: string, pullRequestNumber: number) =>
  JSON.stringify([repository.trim().toLowerCase(), pullRequestNumber]);

function snapshotRows<T>(rows: readonly T[]): T[] {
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

function safeAdd(left: number, right: number, label: string): number {
  const sum = left + right;
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right) || !Number.isSafeInteger(sum))
    throw new Error(`Unsafe ${label}`);
  return sum;
}

function averagePerPr(actualMicros: number, pullRequests: number): number {
  return pullRequests === 0 ? 0 : actualMicros / pullRequests;
}

/**
 * Explain how repeated reviews contribute to actual cost per PR in each exact
 * corpus and versioned agent, preset, and model group. Reuses
 * `baselineCostEvidenceReport` without altering existing percentiles, pricing,
 * or baseline artifacts.
 */
export function presetCostDistributionReport(
  input: BaselineCostEvidenceInput,
): PresetCostDistributionReport {
  if (
    !input ||
    !Array.isArray(input.evaluations) ||
    !Array.isArray(input.mappings) ||
    !Array.isArray(input.observations)
  )
    throw new Error('Invalid baseline cost evidence input');

  const evaluations = snapshotRows(input.evaluations);
  const mappings = snapshotRows(input.mappings);
  const observations = snapshotRows(input.observations);

  const baseline = baselineCostEvidenceReport({ evaluations, mappings, observations });

  const groupKeysByRun = new Map<string, string>();
  for (const { receipt, configuration } of evaluations) {
    if (!groupKeysByRun.has(receipt.runId)) {
      groupKeysByRun.set(receipt.runId, groupIdentity(receipt.corpusDigest, configuration));
    }
  }

  const mappingsByCase = new Map<string, (typeof mappings)[number]>();
  for (const mapping of mappings) {
    mappingsByCase.set(caseIdentity(mapping.evaluationRunId, mapping.caseId), mapping);
  }

  const pullRequestsByGroup = new Map<
    string,
    Map<string, { runs: number; actualMicros: number }>
  >();
  for (const group of baseline.groups) {
    if (group.costCoverage.complete && group.costPerPrStatus === 'measured' && group.costPerPr) {
      pullRequestsByGroup.set(groupIdentity(group.corpusDigest, group.configuration), new Map());
    }
  }

  for (const observation of observations) {
    const groupKey = groupKeysByRun.get(observation.evaluationRunId);
    if (!groupKey) continue;
    const pullRequests = pullRequestsByGroup.get(groupKey);
    if (!pullRequests) continue;
    const mapping = mappingsByCase.get(
      caseIdentity(observation.evaluationRunId, observation.caseId),
    );
    if (!mapping) continue;

    const prKey = pullRequestIdentity(mapping.repository, mapping.pullRequestNumber);
    const current = pullRequests.get(prKey) ?? { runs: 0, actualMicros: 0 };
    current.runs = safeAdd(current.runs, 1, 'run total');
    current.actualMicros = safeAdd(
      current.actualMicros,
      observation.actualMicros,
      'actual cost total',
    );
    pullRequests.set(prKey, current);
  }

  return {
    version: 1,
    groups: baseline.groups.map((group) => {
      if (
        !group.costCoverage.complete ||
        group.costPerPrStatus !== 'measured' ||
        group.costPerPr === null
      ) {
        return {
          ...group,
          costDistribution: null,
          costDistributionStatus: 'unavailable' as const,
        };
      }

      const groupKey = groupIdentity(group.corpusDigest, group.configuration);
      const pullRequests = pullRequestsByGroup.get(groupKey) ?? new Map();

      let singlePrCount = 0;
      let singleRuns = 0;
      let singleActualMicros = 0;
      let multiplePrCount = 0;
      let multipleRuns = 0;
      let multipleActualMicros = 0;

      for (const entry of pullRequests.values()) {
        if (entry.runs === 1) {
          singlePrCount = safeAdd(singlePrCount, 1, 'pull request total');
          singleRuns = safeAdd(singleRuns, entry.runs, 'run total');
          singleActualMicros = safeAdd(singleActualMicros, entry.actualMicros, 'actual cost total');
        } else {
          multiplePrCount = safeAdd(multiplePrCount, 1, 'pull request total');
          multipleRuns = safeAdd(multipleRuns, entry.runs, 'run total');
          multipleActualMicros = safeAdd(
            multipleActualMicros,
            entry.actualMicros,
            'actual cost total',
          );
        }
      }

      const totalPullRequests = safeAdd(singlePrCount, multiplePrCount, 'pull request total');
      const totalRuns = safeAdd(singleRuns, multipleRuns, 'run total');
      const totalActualMicros = safeAdd(
        singleActualMicros,
        multipleActualMicros,
        'actual cost total',
      );

      if (
        !Number.isSafeInteger(group.costPerPr.totalActualMicros) ||
        totalPullRequests !== group.costPerPr.pullRequests ||
        totalRuns !== group.costPerPr.runs ||
        totalActualMicros !== group.costPerPr.totalActualMicros
      ) {
        throw new Error('Cost distribution reconciliation failed');
      }

      return {
        ...group,
        costDistribution: {
          singleRun: {
            pullRequests: singlePrCount,
            runs: singleRuns,
            actualMicros: singleActualMicros,
            averageActualMicrosPerPr: averagePerPr(singleActualMicros, singlePrCount),
          },
          multipleRun: {
            pullRequests: multiplePrCount,
            runs: multipleRuns,
            actualMicros: multipleActualMicros,
            averageActualMicrosPerPr: averagePerPr(multipleActualMicros, multiplePrCount),
          },
          reconciliation: {
            pullRequests: totalPullRequests,
            runs: totalRuns,
            actualMicros: totalActualMicros,
          },
        },
        costDistributionStatus: 'measured' as const,
      };
    }),
  };
}
