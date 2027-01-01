import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

export interface PresetPrFindingRatesInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface PresetPrFindingRatesReport {
  readonly version: 1;
  readonly groups: Array<
    GroupedReceiptReport['groups'][number] & {
      pullRequests: Array<{
        runId: string;
        repository: string;
        pullRequestNumber: number;
        completedCases: number;
        truePositives: number;
        falsePositives: number;
        falseNegatives: number;
        precision: number | null;
        recall: number | null;
      }>;
      unmapped: {
        completedCases: number;
        truePositives: number;
        falsePositives: number;
        falseNegatives: number;
      };
    }
  >;
}

/** One validated, detached view shared by reports that derive multiple projections. */
export interface CapturedPresetPrFindingRatesInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly report: PresetPrFindingRatesReport;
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
const prIdentity = (runId: string, repository: string, number: number) =>
  JSON.stringify([runId, repository.trim().toLowerCase(), number]);

/** Offline per mapped PR finding precision and recall for each versioned preset group. */
export function presetPrFindingRatesReport(
  input: PresetPrFindingRatesInput,
): PresetPrFindingRatesReport {
  return capturePresetPrFindingRatesInput(input).report;
}

/** Internal capture path so paired reports reuse precisely the rows used for PR rates. */
export function capturePresetPrFindingRatesInput(
  input: PresetPrFindingRatesInput,
): CapturedPresetPrFindingRatesInput {
  if (
    !input ||
    !Array.isArray(input.evaluations) ||
    !Array.isArray(input.mappings) ||
    input.evaluations.length > 10000
  )
    throw new Error('Invalid preset PR finding rates input');

  const evaluations: GroupedReceiptInput[] = [];
  for (let index = 0; index < input.evaluations.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(input.evaluations, String(index));
    if (!descriptor || !('value' in descriptor))
      throw new Error('Invalid preset PR finding rates input');
    evaluationDocumentDigest(descriptor.value);
    evaluations.push(JSON.parse(JSON.stringify(descriptor.value)) as GroupedReceiptInput);
  }
  const mappings: EvaluationCasePullRequestMapping[] = [];
  for (let index = 0; index < input.mappings.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(input.mappings, String(index));
    if (!descriptor || !('value' in descriptor))
      throw new Error('Invalid preset PR finding rates input');
    evaluationDocumentDigest(descriptor.value);
    mappings.push(JSON.parse(JSON.stringify(descriptor.value)) as EvaluationCasePullRequestMapping);
  }

  const base = groupedReceiptReport(evaluations);
  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, GroupedReceiptInput['configuration']>();
  for (const { receipt, configuration } of evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    configurations.set(receipt.runId, configuration);
  }

  const buckets = new Map<
    string,
    {
      groupKey: string;
      runId: string;
      repository: string;
      pullRequestNumber: number;
      completedCases: number;
      truePositives: number;
      falsePositives: number;
      falseNegatives: number;
    }
  >();
  const unmapped = new Map<
    string,
    {
      completedCases: number;
      truePositives: number;
      falsePositives: number;
      falseNegatives: number;
    }
  >();
  const resultsByCase = new Map<string, EvaluationReceipt['results'][number]>();
  const groupByRun = new Map<string, string>();

  for (const group of base.groups) {
    unmapped.set(groupIdentity(group.corpusDigest, group.configuration), {
      completedCases: 0,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
    });
  }
  for (const [runId, receipt] of runs) {
    const configuration = configurations.get(runId);
    if (!configuration) continue;
    const key = groupIdentity(receipt.corpusDigest, configuration);
    groupByRun.set(runId, key);
    if (receipt.outcome.status !== 'completed') continue;
    for (const result of receipt.results)
      resultsByCase.set(caseIdentity(runId, result.caseId), result);
  }

  const mappedCases = new Set<string>();
  for (const mapping of mappings) {
    const key = caseIdentity(mapping.evaluationRunId, mapping.caseId);
    const receipt = runs.get(mapping.evaluationRunId);
    const configuration = configurations.get(mapping.evaluationRunId);
    const result = resultsByCase.get(key);
    if (
      !receipt ||
      receipt.outcome.status !== 'completed' ||
      !result ||
      mappedCases.has(key) ||
      typeof mapping.repository !== 'string' ||
      !mapping.repository.trim() ||
      !Number.isSafeInteger(mapping.pullRequestNumber) ||
      mapping.pullRequestNumber < 1 ||
      mapping.preset !== configuration?.preset
    )
      throw new Error('Invalid evaluation case pull-request mapping');
    mappedCases.add(key);
    const groupKey = groupByRun.get(mapping.evaluationRunId);
    if (!groupKey) continue;
    const identity = prIdentity(
      mapping.evaluationRunId,
      mapping.repository,
      mapping.pullRequestNumber,
    );
    let bucket = buckets.get(identity);
    if (!bucket) {
      bucket = {
        groupKey,
        runId: mapping.evaluationRunId,
        repository: mapping.repository.trim().toLowerCase(),
        pullRequestNumber: mapping.pullRequestNumber,
        completedCases: 0,
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
      };
      buckets.set(identity, bucket);
    }
    bucket.completedCases++;
    bucket.truePositives += result.truePositives;
    bucket.falsePositives += result.falsePositives;
    bucket.falseNegatives += result.falseNegatives;
  }

  for (const [runId, receipt] of runs) {
    if (receipt.outcome.status !== 'completed') continue;
    const groupKey = groupByRun.get(runId);
    const counts = groupKey ? unmapped.get(groupKey) : undefined;
    if (!counts) continue;
    for (const result of receipt.results) {
      if (mappedCases.has(caseIdentity(runId, result.caseId))) continue;
      counts.completedCases++;
      counts.truePositives += result.truePositives;
      counts.falsePositives += result.falsePositives;
      counts.falseNegatives += result.falseNegatives;
    }
  }

  const report: PresetPrFindingRatesReport = {
    version: 1,
    groups: base.groups.map((group) => {
      const groupKey = groupIdentity(group.corpusDigest, group.configuration);
      const rows = [...buckets.values()]
        .filter((row) => row.groupKey === groupKey)
        .sort(
          (a, b) =>
            a.runId.localeCompare(b.runId) ||
            a.repository.localeCompare(b.repository) ||
            a.pullRequestNumber - b.pullRequestNumber,
        )
        .map(({ groupKey: _groupKey, ...row }) => ({
          ...row,
          precision:
            row.truePositives + row.falsePositives
              ? row.truePositives / (row.truePositives + row.falsePositives)
              : null,
          recall:
            row.truePositives + row.falseNegatives
              ? row.truePositives / (row.truePositives + row.falseNegatives)
              : null,
        }));
      return { ...group, pullRequests: rows, unmapped: unmapped.get(groupKey)! };
    }),
  };
  return { evaluations, mappings, report };
}
