import type { EvaluationReceipt } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  captureMappedInlineCommentsInput,
  type MappedInlineCommentsInput,
} from './mapped-inline-comments.js';
import {
  presetPairedQualityShift,
  type PresetPairedQualityShiftInput,
} from './preset-paired-quality-shift.js';

type Configuration = GroupedReceiptInput['configuration'];
type Selector = PresetPairedQualityShiftInput['left'];
type Exclusions = ReturnType<typeof presetPairedQualityShift>['excludedPullRequests'];

export interface MatchedInlineVolumeInput extends MappedInlineCommentsInput {
  readonly left: Selector;
  readonly right: Selector;
}

export interface MatchedInlineVolumeReport {
  readonly version: 1;
  readonly left: Selector;
  readonly right: Selector;
  readonly cohortStatus: 'measured' | 'empty';
  readonly pairedPullRequests: readonly {
    readonly repository: string;
    readonly pullRequestNumber: number;
    readonly leftInlineComments: number;
    readonly rightInlineComments: number;
    readonly change: number;
  }[];
  readonly changeCounts: {
    readonly increased: number;
    readonly decreased: number;
    readonly unchanged: number;
  };
  readonly excludedPullRequests: Exclusions;
}

const groupKey = (corpus: string, c: Configuration) =>
  JSON.stringify([
    corpus,
    c.agent,
    c.agentVersion,
    c.preset,
    c.presetVersion,
    c.model,
    c.modelVersion,
  ]);
const prKey = (repository: string, number: number) =>
  JSON.stringify([repository.trim().toLowerCase(), number]);

function inlineCountsByPr(
  evaluations: readonly GroupedReceiptInput[],
  mappings: readonly EvaluationCasePullRequestMapping[],
  selector: Selector,
): Map<string, number> {
  const runs = new Map<string, EvaluationReceipt>();
  for (const { receipt, configuration } of evaluations) {
    if (
      groupKey(receipt.corpusDigest, configuration) ===
      groupKey(selector.corpusDigest, selector.configuration)
    )
      if (!runs.has(receipt.runId)) runs.set(receipt.runId, receipt);
  }
  const resultByCase = new Map<string, EvaluationReceipt['results'][number]>();
  for (const [runId, receipt] of runs)
    if (receipt.outcome.status === 'completed')
      for (const result of receipt.results)
        resultByCase.set(JSON.stringify([runId, result.caseId]), result);

  const totals = new Map<string, number>();
  const seenCases = new Set<string>();
  for (const mapping of mappings) {
    const run = runs.get(mapping.evaluationRunId);
    if (!run || run.outcome.status !== 'completed') continue;
    const caseKey = JSON.stringify([mapping.evaluationRunId, mapping.caseId]);
    const result = resultByCase.get(caseKey);
    if (!result || seenCases.has(caseKey)) continue;
    seenCases.add(caseKey);
    const key = prKey(mapping.repository, mapping.pullRequestNumber);
    totals.set(key, (totals.get(key) ?? 0) + result.inlineComments);
  }
  return totals;
}

/** Compare inline comment totals for PRs with identical mapped case/head coverage. */
export function matchedInlineVolume(input: MatchedInlineVolumeInput): MatchedInlineVolumeReport {
  const snapshot = captureMappedInlineCommentsInput(input);
  const paired = presetPairedQualityShift({
    evaluations: snapshot.evaluations,
    mappings: snapshot.mappings,
    left: input.left,
    right: input.right,
  });
  const leftCounts = inlineCountsByPr(snapshot.evaluations, snapshot.mappings, input.left);
  const rightCounts = inlineCountsByPr(snapshot.evaluations, snapshot.mappings, input.right);
  const pairedPullRequests = paired.pairedPullRequests.map((pr) => {
    const key = prKey(pr.repository, pr.pullRequestNumber);
    const leftInlineComments = leftCounts.get(key) ?? 0;
    const rightInlineComments = rightCounts.get(key) ?? 0;
    return {
      repository: pr.repository,
      pullRequestNumber: pr.pullRequestNumber,
      leftInlineComments,
      rightInlineComments,
      change: rightInlineComments - leftInlineComments,
    };
  });
  const changeCounts = { increased: 0, decreased: 0, unchanged: 0 };
  for (const pr of pairedPullRequests) {
    if (pr.change > 0) changeCounts.increased++;
    else if (pr.change < 0) changeCounts.decreased++;
    else changeCounts.unchanged++;
  }
  return {
    version: 1,
    left: input.left,
    right: input.right,
    cohortStatus: pairedPullRequests.length ? 'measured' : 'empty',
    pairedPullRequests,
    changeCounts,
    excludedPullRequests: paired.excludedPullRequests,
  };
}
