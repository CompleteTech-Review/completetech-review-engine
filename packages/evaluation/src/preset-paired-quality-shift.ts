import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesReport,
} from './preset-pr-finding-rates.js';

type Configuration = GroupedReceiptInput['configuration'];
export interface PresetPairedQualityShiftInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly left: { readonly corpusDigest: string; readonly configuration: Configuration };
  readonly right: { readonly corpusDigest: string; readonly configuration: Configuration };
}
type Counts = {
  completedCases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
};
type Rates = Counts & { precision: number | null; recall: number | null };
type ExclusionReason =
  'no_matching_pull_request' | 'ambiguous_run_membership' | 'case_coverage_mismatch';
export interface PresetPairedQualityShiftReport {
  readonly version: 1;
  readonly left: { readonly corpusDigest: string; readonly configuration: Configuration };
  readonly right: { readonly corpusDigest: string; readonly configuration: Configuration };
  readonly pairedPullRequests: readonly {
    readonly repository: string;
    readonly pullRequestNumber: number;
    readonly completedCases: number;
    readonly left: Rates;
    readonly right: Rates;
  }[];
  readonly excludedPullRequests: {
    readonly left: readonly {
      repository: string;
      pullRequestNumber: number;
      reason: ExclusionReason;
    }[];
    readonly right: readonly {
      repository: string;
      pullRequestNumber: number;
      reason: ExclusionReason;
    }[];
  };
  readonly unmapped: { readonly left: Counts; readonly right: Counts };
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
const runPrKey = (runId: string, repository: string, number: number) =>
  JSON.stringify([runId, repository.trim().toLowerCase(), number]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const snapshotValue = <T>(value: T): T => {
  evaluationDocumentDigest(value);
  return JSON.parse(JSON.stringify(value)) as T;
};
const emptyCounts = (): Counts => ({
  completedCases: 0,
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
});
const withRates = (counts: Counts): Rates => ({
  ...counts,
  precision:
    counts.truePositives + counts.falsePositives
      ? counts.truePositives / (counts.truePositives + counts.falsePositives)
      : null,
  recall:
    counts.truePositives + counts.falseNegatives
      ? counts.truePositives / (counts.truePositives + counts.falseNegatives)
      : null,
});

type CaseEntry = {
  headDigest: string;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
};
type PrRow = PresetPrFindingRatesReport['groups'][number]['pullRequests'][number];
type SelectedPr = {
  row: PrRow;
  cases: Map<string, CaseEntry>;
};
type MembershipIndex = {
  byRun: Map<string, EvaluationReceipt>;
  casesByRunPr: Map<string, Map<string, CaseEntry>>;
};

function selectedGroup(
  report: PresetPrFindingRatesReport,
  selector: PresetPairedQualityShiftInput['left'],
) {
  const key = groupKey(selector.corpusDigest, selector.configuration);
  const matches = report.groups.filter(
    (group) => groupKey(group.corpusDigest, group.configuration) === key,
  );
  if (matches.length !== 1)
    throw new Error('Each paired group must select exactly one report group');
  return matches[0]!;
}

function buildMembershipIndex(
  evaluations: readonly GroupedReceiptInput[],
  mappings: readonly EvaluationCasePullRequestMapping[],
): MembershipIndex {
  const byRun = new Map<string, EvaluationReceipt>();
  for (const { receipt } of evaluations)
    if (!byRun.has(receipt.runId)) byRun.set(receipt.runId, receipt);
  const resultByRunCase = new Map<string, EvaluationReceipt['results'][number]>();
  for (const [runId, receipt] of byRun)
    if (receipt.outcome.status === 'completed')
      for (const result of receipt.results)
        resultByRunCase.set(JSON.stringify([runId, result.caseId]), result);
  const casesByRunPr = new Map<string, Map<string, CaseEntry>>();
  for (const mapping of mappings) {
    const result = resultByRunCase.get(JSON.stringify([mapping.evaluationRunId, mapping.caseId]));
    if (!result) continue;
    const key = runPrKey(mapping.evaluationRunId, mapping.repository, mapping.pullRequestNumber);
    let cases = casesByRunPr.get(key);
    if (!cases) {
      cases = new Map<string, CaseEntry>();
      casesByRunPr.set(key, cases);
    }
    cases.set(mapping.caseId, {
      headDigest: result.headDigest,
      truePositives: result.truePositives,
      falsePositives: result.falsePositives,
      falseNegatives: result.falseNegatives,
    });
  }
  return { byRun, casesByRunPr };
}

function selectedPullRequests(
  index: MembershipIndex,
  group: PresetPrFindingRatesReport['groups'][number],
): Map<string, SelectedPr[]> {
  const rows = new Map<string, SelectedPr[]>();
  for (const row of group.pullRequests) {
    if (!index.byRun.has(row.runId)) throw new Error('Inconsistent preset PR finding rates report');
    const key = prKey(row.repository, row.pullRequestNumber);
    const cases =
      index.casesByRunPr.get(runPrKey(row.runId, row.repository, row.pullRequestNumber)) ??
      new Map<string, CaseEntry>();
    const bucket = rows.get(key) ?? [];
    bucket.push({ row, cases });
    rows.set(key, bucket);
  }
  return rows;
}

/** Compare two explicitly selected pinned groups on identical mapped PR case/head coverage. */
export function presetPairedQualityShift(
  input: PresetPairedQualityShiftInput,
): PresetPairedQualityShiftReport {
  if (!input || !input.left || !input.right)
    throw new Error('Invalid preset paired quality shift input');
  const left = snapshotValue(input.left);
  const right = snapshotValue(input.right);
  if (
    left.corpusDigest !== right.corpusDigest ||
    left.configuration.agent !== right.configuration.agent ||
    left.configuration.agentVersion !== right.configuration.agentVersion ||
    left.configuration.preset !== right.configuration.preset ||
    left.configuration.presetVersion !== right.configuration.presetVersion ||
    groupKey(left.corpusDigest, left.configuration) ===
      groupKey(right.corpusDigest, right.configuration)
  )
    throw new Error('Paired groups must share corpus, agent and preset pins');
  if (!Array.isArray(input.evaluations) || !Array.isArray(input.mappings))
    throw new Error('Invalid preset PR finding rates input');
  if (input.evaluations.length > 10000) throw new Error('Invalid report input');
  // Snapshot once so validation and membership indexing share identical stable inputs.
  const evaluations = input.evaluations.map(snapshotValue);
  const mappings = input.mappings.map(snapshotValue);
  const report = presetPrFindingRatesReport({ evaluations, mappings });
  const leftGroup = selectedGroup(report, left);
  const rightGroup = selectedGroup(report, right);

  const index = buildMembershipIndex(evaluations, mappings);
  const leftRows = selectedPullRequests(index, leftGroup);
  const rightRows = selectedPullRequests(index, rightGroup);
  const keys = [...new Set([...leftRows.keys(), ...rightRows.keys()])].sort(compare);
  const pairedPullRequests: PresetPairedQualityShiftReport['pairedPullRequests'][number][] = [];
  const excluded: {
    left: PresetPairedQualityShiftReport['excludedPullRequests']['left'][number][];
    right: PresetPairedQualityShiftReport['excludedPullRequests']['right'][number][];
  } = { left: [], right: [] };
  for (const key of keys) {
    const left = leftRows.get(key) ?? [];
    const right = rightRows.get(key) ?? [];
    const representative = (left[0] ?? right[0])!.row;
    const identity = {
      repository: representative.repository,
      pullRequestNumber: representative.pullRequestNumber,
    };
    const reason: ExclusionReason | undefined =
      left.length > 1 || right.length > 1
        ? 'ambiguous_run_membership'
        : left.length === 0 || right.length === 0
          ? 'no_matching_pull_request'
          : !sameCoverage(left[0]!.cases, right[0]!.cases)
            ? 'case_coverage_mismatch'
            : undefined;
    if (reason) {
      if (left.length) excluded.left.push({ ...identity, reason });
      if (right.length) excluded.right.push({ ...identity, reason });
      continue;
    }
    const leftCounts = sumCommon(left[0]!.cases);
    const rightCounts = sumCommon(right[0]!.cases);
    pairedPullRequests.push({
      ...identity,
      completedCases: leftCounts.completedCases,
      left: withRates(leftCounts),
      right: withRates(rightCounts),
    });
  }
  return {
    version: 1,
    left,
    right,
    pairedPullRequests,
    excludedPullRequests: excluded,
    unmapped: { left: { ...leftGroup.unmapped }, right: { ...rightGroup.unmapped } },
  };
}

function sameCoverage(left: SelectedPr['cases'], right: SelectedPr['cases']): boolean {
  if (left.size !== right.size) return false;
  for (const [caseId, item] of left)
    if (right.get(caseId)?.headDigest !== item.headDigest) return false;
  return true;
}
function sumCommon(cases: SelectedPr['cases']): Counts {
  const counts = emptyCounts();
  for (const item of cases.values()) {
    counts.completedCases++;
    counts.truePositives += item.truePositives;
    counts.falsePositives += item.falsePositives;
    counts.falseNegatives += item.falseNegatives;
  }
  return counts;
}
