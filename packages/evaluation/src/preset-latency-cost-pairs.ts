import { presetPrMeasurementOverlap } from './preset-pr-measurement-overlap.js';
import type { PresetPrMeasurementOverlapInput } from './preset-pr-measurement-overlap.js';
import { reviewLatencyByPullRequest } from './review-latency-by-pull-request.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface PresetLatencyCostPairsReport {
  readonly version: 1;
  readonly groups: readonly {
    readonly corpusDigest: string;
    readonly configuration: GroupedReceiptInput['configuration'];
    readonly pullRequests: {
      readonly both: number;
      readonly costOnly: number;
      readonly latencyOnly: number;
      readonly neither: number;
    };
    readonly pairs: readonly {
      readonly repository: string;
      readonly pullRequestNumber: number;
      readonly actualMicros: number;
      readonly durationMs: number;
      readonly late: boolean;
    }[];
  }[];
}

const groupKey = (corpusDigest: string, c: GroupedReceiptInput['configuration']) =>
  JSON.stringify([
    corpusDigest,
    c.agent,
    c.agentVersion,
    c.preset,
    c.presetVersion,
    c.model,
    c.modelVersion,
  ]);
const prKey = (repository: string, number: number) =>
  JSON.stringify([repository.toLowerCase(), number]);

/** Pair complete mapped PR costs with their earliest verified offline review latency. */
export function presetLatencyCostPairs(
  input: PresetPrMeasurementOverlapInput,
): PresetLatencyCostPairsReport {
  const overlap = presetPrMeasurementOverlap(input);
  const latency = reviewLatencyByPullRequest({
    receipts: input.evaluations,
    mappings: input.mappings,
    admissions: input.admissions,
    publications: input.publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
  });

  const runGroup = new Map<string, string>();
  const runReceipt = new Map<string, GroupedReceiptInput['receipt']>();
  for (const item of input.evaluations) {
    if (runGroup.has(item.receipt.runId)) continue;
    runGroup.set(item.receipt.runId, groupKey(item.receipt.corpusDigest, item.configuration));
    runReceipt.set(item.receipt.runId, item.receipt);
  }
  const mappingByCase = new Map<string, (typeof input.mappings)[number]>();
  for (const mapping of input.mappings) {
    mappingByCase.set(JSON.stringify([mapping.evaluationRunId, mapping.caseId]), mapping);
  }
  const totalsByGroup = new Map<string, Map<string, number>>();
  const seen = new Set<string>();
  for (const observation of input.observations) {
    const caseKey = JSON.stringify([observation.evaluationRunId, observation.caseId]);
    if (seen.has(caseKey)) throw new Error('Invalid or duplicate cost observation identity');
    seen.add(caseKey);
    const mapping = mappingByCase.get(caseKey);
    const group = runGroup.get(observation.evaluationRunId);
    const receipt = runReceipt.get(observation.evaluationRunId);
    if (!mapping || !group || !receipt || receipt.outcome.status !== 'completed') continue;
    const identity = prKey(mapping.repository, mapping.pullRequestNumber);
    let totals = totalsByGroup.get(group);
    if (!totals) {
      totals = new Map();
      totalsByGroup.set(group, totals);
    }
    const total = (totals.get(identity) ?? 0) + observation.actualMicros;
    if (!Number.isSafeInteger(total))
      throw new Error('Preset PR cost total exceeds safe integer range');
    totals.set(identity, total);
  }

  const latencyGroups = new Map(
    latency.groups.map((group) => [groupKey(group.corpusDigest, group.configuration), group]),
  );
  return {
    version: 1,
    groups: overlap.groups.map((group) => {
      const key = groupKey(group.corpusDigest, group.configuration);
      const latencyGroup = latencyGroups.get(key);
      if (!latencyGroup) throw new Error('Inconsistent preset group coverage');
      const latencyByPr = new Map(
        latencyGroup.pullRequestLatency.map((row) => [
          prKey(row.repository, row.pullRequestNumber),
          row,
        ]),
      );
      const costs = totalsByGroup.get(key) ?? new Map<string, number>();
      const pairs = group.pullRequestMeasurements
        .filter((row) => row.costMeasured && row.latencyMeasured)
        .flatMap((row) => {
          const identity = prKey(row.repository, row.pullRequestNumber);
          const review = latencyByPr.get(identity)?.earliestVerifiedReview;
          const actualMicros = costs.get(identity);
          if (review === undefined || review === null || actualMicros === undefined) return [];
          return [
            {
              repository: row.repository.toLowerCase(),
              pullRequestNumber: row.pullRequestNumber,
              actualMicros,
              durationMs: review.durationMs,
              late: review.late,
            },
          ];
        });
      if (pairs.length !== group.pullRequests.both)
        throw new Error('Inconsistent paired PR measurements');
      return {
        corpusDigest: group.corpusDigest,
        configuration: group.configuration,
        pullRequests: group.pullRequests,
        pairs,
      };
    }),
  };
}
