import { CostPerPullRequestEntrySchema } from '@ctr/core';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
} from './baseline-cost-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface PresetRepeatReviewCostBucket {
  readonly runs: number;
  readonly actualMicros: number;
}

export interface PresetRepeatReviewCostTie {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly completedAt: string;
  readonly reviewRunIds: string[];
}

export interface PresetRepeatReviewCostsReport {
  readonly version: 1;
  readonly groups: Array<{
    readonly corpusDigest: string;
    readonly configuration: GroupedReceiptInput['configuration'];
    readonly complete: boolean;
    readonly first: PresetRepeatReviewCostBucket | null;
    readonly subsequent: PresetRepeatReviewCostBucket | null;
    readonly ties: PresetRepeatReviewCostTie[];
    readonly reconciledActualMicros: number | null;
  }>;
}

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
const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
interface ObservedRun {
  repository: string;
  pullRequestNumber: number;
  completedAt: string;
  completedAtMs: number;
  reviewRunId: string;
  actualMicros: number;
}

function checkedAdd(total: number, value: number): number {
  const result = total + value;
  if (!Number.isSafeInteger(result))
    throw new Error('Preset repeat review cost exceeds safe integer range');
  return result;
}

/** Split complete preset-group cost evidence into earliest and repeat runs per PR. */
export function presetRepeatReviewCosts(
  input: BaselineCostEvidenceInput,
): PresetRepeatReviewCostsReport {
  // This establishes the canonical mapping, observation, preset, identity and
  // complete-coverage rules before deriving the local split.
  const baseline = baselineCostEvidenceReport(input);
  const mappings = input.mappings.map((row) => {
    evaluationDocumentDigest(row);
    return JSON.parse(JSON.stringify(row)) as BaselineCostEvidenceInput['mappings'][number];
  });
  const observations = input.observations.map((row) => {
    evaluationDocumentDigest(row);
    return JSON.parse(JSON.stringify(row)) as BaselineCostEvidenceInput['observations'][number];
  });
  const runById = new Map<
    string,
    {
      receipt: EvaluationReceipt;
      configuration: GroupedReceiptInput['configuration'];
      groupKey: string;
    }
  >();
  for (const item of input.evaluations) {
    if (!runById.has(item.receipt.runId)) {
      runById.set(item.receipt.runId, {
        receipt: item.receipt,
        configuration: item.configuration,
        groupKey: groupIdentity(item.receipt.corpusDigest, item.configuration),
      });
    }
  }
  const mappingByCase = new Map(
    mappings.map((mapping) => [caseIdentity(mapping.evaluationRunId, mapping.caseId), mapping]),
  );
  const grouped = new Map<string, Map<string, ObservedRun[]>>();

  for (const observation of observations) {
    const run = runById.get(observation.evaluationRunId);
    const mapping = mappingByCase.get(
      caseIdentity(observation.evaluationRunId, observation.caseId),
    );
    if (!run || !mapping) throw new Error('Invalid repeat review cost association');
    const entry = CostPerPullRequestEntrySchema.parse({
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
    const prs = grouped.get(run.groupKey) ?? new Map<string, ObservedRun[]>();
    const prKey = `${entry.repository.toLowerCase()}#${entry.pullRequestNumber}`;
    const runs = prs.get(prKey) ?? [];
    runs.push({
      repository: entry.repository,
      pullRequestNumber: entry.pullRequestNumber,
      completedAt: entry.completedAt,
      completedAtMs: Date.parse(entry.completedAt),
      reviewRunId: entry.reviewRunId!,
      actualMicros: entry.actualMicros,
    });
    prs.set(prKey, runs);
    grouped.set(run.groupKey, prs);
  }

  return {
    version: 1,
    groups: baseline.groups.map((group) => {
      const groupKey = groupIdentity(group.corpusDigest, group.configuration);
      if (!group.costCoverage.complete || !group.costPerPr) {
        return {
          corpusDigest: group.corpusDigest,
          configuration: group.configuration,
          complete: false,
          first: null,
          subsequent: null,
          ties: [],
          reconciledActualMicros: null,
        };
      }
      let firstRuns = 0;
      let subsequentRuns = 0;
      let firstMicros = 0;
      let subsequentMicros = 0;
      const ties: PresetRepeatReviewCostTie[] = [];
      const prs = grouped.get(groupKey) ?? new Map<string, ObservedRun[]>();
      for (const runs of prs.values()) {
        let earliest = Number.POSITIVE_INFINITY;
        for (const run of runs) earliest = Math.min(earliest, run.completedAtMs);
        const first = runs.filter((run) => run.completedAtMs === earliest);
        const subsequent = runs.filter((run) => run.completedAtMs !== earliest);
        for (const run of first) {
          firstRuns++;
          firstMicros = checkedAdd(firstMicros, run.actualMicros);
        }
        for (const run of subsequent) {
          subsequentRuns++;
          subsequentMicros = checkedAdd(subsequentMicros, run.actualMicros);
        }
        if (first.length > 1) {
          const representative = [...first].sort((a, b) => compare(a.repository, b.repository))[0]!;
          ties.push({
            repository: representative.repository,
            pullRequestNumber: representative.pullRequestNumber,
            completedAt: new Date(earliest).toISOString(),
            reviewRunIds: first.map((run) => run.reviewRunId).sort(compare),
          });
        }
      }
      ties.sort(
        (a, b) =>
          compare(a.repository.toLowerCase(), b.repository.toLowerCase()) ||
          a.pullRequestNumber - b.pullRequestNumber,
      );
      const reconciledActualMicros = checkedAdd(firstMicros, subsequentMicros);
      if (reconciledActualMicros !== group.costPerPr.totalActualMicros) {
        throw new Error('Preset repeat review costs do not reconcile with baseline cost');
      }
      return {
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        complete: true,
        first: { runs: firstRuns, actualMicros: firstMicros },
        subsequent: { runs: subsequentRuns, actualMicros: subsequentMicros },
        ties,
        reconciledActualMicros,
      };
    }),
  };
}
