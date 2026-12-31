import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
} from '@ctr/db';
import { groupedReceiptReport, type GroupedReceiptInput } from './grouped-receipt-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
type IncompleteStatus = 'failed' | 'cancelled' | 'timed_out' | 'incomplete';
type Counts = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  blockingTruePositives: number;
  blockingFalsePositives: number;
  cleanCases: number;
  falseBlocks: number;
  inlineComments: number;
};

export interface PresetTimeoutSensitivityReport {
  version: 1;
  groups: Array<{
    corpusDigest: string;
    agent: string;
    agentVersion: string;
    preset: string;
    presetVersion: string;
    model: string;
    modelVersion: string;
    byConfigurationDigest: Array<{
      configurationDigest: string;
      configuration: RecordedConfiguration;
      completedRuns: number;
      completedCases: number;
      incompleteOutcomeCounts: Record<IncompleteStatus, number>;
      measures: Counts & {
        precision: number | null;
        recall: number | null;
        blockingPrecision: number | null;
        falseBlockRate: number | null;
      };
    }>;
  }>;
}

type DigestAggregate = {
  configuration: RecordedConfiguration;
  completedRuns: number;
  completedCases: number;
  incompleteOutcomeCounts: Record<IncompleteStatus, number>;
  results: EvaluationCaseResult[];
};

/** Offline digest-level timeout breakdown for the pooled grouped receipt report. */
export function presetTimeoutSensitivity(
  inputs: readonly GroupedReceiptInput[],
): PresetTimeoutSensitivityReport {
  // This is the authoritative binding, evidence, scorer, and run-identity validation path.
  const pooled = groupedReceiptReport(inputs);
  const groups = new Map<string, Map<string, DigestAggregate>>();
  const seenRuns = new Set<string>();
  for (const input of inputs) {
    const { receipt, configuration } = JSON.parse(JSON.stringify(input)) as GroupedReceiptInput;
    if (seenRuns.has(receipt.runId)) continue;
    seenRuns.add(receipt.runId);
    const groupKey = JSON.stringify([
      receipt.corpusDigest,
      configuration.agent,
      configuration.agentVersion,
      configuration.preset,
      configuration.presetVersion,
      configuration.model,
      configuration.modelVersion,
    ]);
    let byDigest = groups.get(groupKey);
    if (!byDigest) {
      byDigest = new Map();
      groups.set(groupKey, byDigest);
    }
    const digest = receipt.configurationDigest;
    let aggregate = byDigest.get(digest);
    if (!aggregate) {
      aggregate = {
        configuration,
        completedRuns: 0,
        completedCases: 0,
        incompleteOutcomeCounts: { failed: 0, cancelled: 0, timed_out: 0, incomplete: 0 },
        results: [],
      };
      byDigest.set(digest, aggregate);
    }
    if (receipt.outcome.status === 'completed') {
      aggregate.completedRuns++;
      aggregate.completedCases += receipt.results.length;
      aggregate.results.push(...receipt.results);
    } else {
      aggregate.incompleteOutcomeCounts[receipt.outcome.status]++;
    }
  }

  const orderedGroups = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (orderedGroups.length !== pooled.groups.length) throw new Error('Invalid grouped report');
  return {
    version: 1,
    groups: orderedGroups.map(([key, byDigest], index) => {
      const [corpusDigest, agent, agentVersion, preset, presetVersion, model, modelVersion] =
        JSON.parse(key) as string[];
      const pool = pooled.groups[index];
      if (!pool || pool.corpusDigest !== corpusDigest) throw new Error('Invalid grouped report');
      return {
        corpusDigest: corpusDigest!,
        agent: agent!,
        agentVersion: agentVersion!,
        preset: preset!,
        presetVersion: presetVersion!,
        model: model!,
        modelVersion: modelVersion!,
        byConfigurationDigest: [...byDigest.entries()]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([configurationDigest, aggregate]) => {
            if (configurationDigest !== evaluationDocumentDigest(aggregate.configuration))
              throw new Error('Invalid grouped report');
            const sum = (field: keyof EvaluationCaseResult) =>
              aggregate.results.reduce((total, result) => total + Number(result[field]), 0);
            const truePositives = sum('truePositives');
            const falsePositives = sum('falsePositives');
            const falseNegatives = sum('falseNegatives');
            const blockingTruePositives = sum('blockingTruePositives');
            const blockingFalsePositives = sum('blockingFalsePositives');
            const cleanCases = aggregate.results.filter((result) => result.clean).length;
            const falseBlocks = aggregate.results.filter((result) => result.falseBlock).length;
            return {
              configurationDigest,
              configuration: aggregate.configuration,
              completedRuns: aggregate.completedRuns,
              completedCases: aggregate.completedCases,
              incompleteOutcomeCounts: aggregate.incompleteOutcomeCounts,
              measures: {
                truePositives,
                falsePositives,
                falseNegatives,
                precision:
                  truePositives + falsePositives
                    ? truePositives / (truePositives + falsePositives)
                    : null,
                recall:
                  truePositives + falseNegatives
                    ? truePositives / (truePositives + falseNegatives)
                    : null,
                blockingTruePositives,
                blockingFalsePositives,
                blockingPrecision:
                  blockingTruePositives + blockingFalsePositives
                    ? blockingTruePositives / (blockingTruePositives + blockingFalsePositives)
                    : null,
                cleanCases,
                falseBlocks,
                falseBlockRate: cleanCases ? falseBlocks / cleanCases : null,
                inlineComments: sum('inlineComments'),
              },
            };
          }),
      };
    }),
  };
}
