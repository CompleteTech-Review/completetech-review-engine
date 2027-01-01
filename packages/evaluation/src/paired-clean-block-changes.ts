import type { EvaluationCaseResult, EvaluationReceipt } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import {
  cleanPrBlockingRatesReport,
  type CleanPrBlockingRatesReport,
} from './clean-pr-blocking-rates.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

type Configuration = GroupedReceiptInput['configuration'];

export interface PairedCleanBlockGroupSelector {
  readonly corpusDigest: string;
  readonly configuration: Configuration;
}

export interface PairedCleanBlockChangesInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly baseline: PairedCleanBlockGroupSelector;
  readonly candidate: PairedCleanBlockGroupSelector;
}

export interface PairedCleanBlockPullRequestIdentity {
  readonly repository: string;
  readonly pullRequestNumber: number;
}

export type PairedCleanBlockExclusionReason =
  | 'no_matching_pull_request'
  | 'ambiguous_run_membership'
  | 'case_coverage_mismatch'
  | 'non_clean_pull_request';

export interface PairedCleanBlockExcludedPullRequest extends PairedCleanBlockPullRequestIdentity {
  readonly runId: string;
  readonly clean: boolean;
  readonly falseBlock: boolean;
  readonly reason: PairedCleanBlockExclusionReason;
}

export interface PairedCleanBlockSideReconciliation {
  readonly cleanPullRequests: number;
  readonly excludedPullRequests: number;
  readonly falseBlockedPullRequests: number;
  readonly cleanPullRequestFalseBlockRate: number | null;
  readonly cleanPullRequestFalseBlockRateStatus: 'measured' | 'not_measured';
  readonly pairedCleanPullRequests: number;
  readonly pairedFalseBlockedPullRequests: number;
  readonly excludedCleanPullRequests: number;
  readonly excludedCleanFalseBlockedPullRequests: number;
  readonly excludedNonCleanPullRequests: number;
  readonly unmappedCases: number;
  readonly coverage: CleanPrBlockingRatesReport['groups'][number]['cleanPullRequestCoverage'];
  readonly matchesCleanReport: boolean;
}

export interface PairedCleanBlockChangesReport {
  readonly version: 1;
  readonly baseline: PairedCleanBlockGroupSelector;
  readonly candidate: PairedCleanBlockGroupSelector;
  readonly counts: {
    readonly comparable: number;
    readonly both: number;
    readonly neither: number;
    readonly baselineOnly: number;
    readonly candidateOnly: number;
    readonly mixed: number;
    readonly caseCoverageMismatch: number;
    readonly unmatched: number;
    readonly ambiguousRunMembership: number;
  };
  readonly transitions: {
    readonly both: readonly PairedCleanBlockPullRequestIdentity[];
    readonly neither: readonly PairedCleanBlockPullRequestIdentity[];
    readonly baselineOnly: readonly PairedCleanBlockPullRequestIdentity[];
    readonly candidateOnly: readonly PairedCleanBlockPullRequestIdentity[];
  };
  readonly comparableRates: {
    readonly baseline: number | null;
    readonly candidate: number | null;
    readonly status: 'measured' | 'not_measured';
  };
  readonly excludedPullRequests: {
    readonly baseline: readonly PairedCleanBlockExcludedPullRequest[];
    readonly candidate: readonly PairedCleanBlockExcludedPullRequest[];
  };
  readonly reconciliation: {
    readonly baseline: PairedCleanBlockSideReconciliation;
    readonly candidate: PairedCleanBlockSideReconciliation;
  };
}

const groupKey = (corpusDigest: string, configuration: Configuration) =>
  JSON.stringify([
    corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);
const normalizeRepository = (repository: string) => repository.trim().toLowerCase();
const prKey = (repository: string, pullRequestNumber: number) =>
  JSON.stringify([normalizeRepository(repository), pullRequestNumber]);
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareExcluded = (
  a: PairedCleanBlockExcludedPullRequest,
  b: PairedCleanBlockExcludedPullRequest,
) =>
  compareStrings(a.repository, b.repository) ||
  a.pullRequestNumber - b.pullRequestNumber ||
  compareStrings(a.runId, b.runId);

type RunPrAggregate = {
  readonly runId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  clean: boolean;
  falseBlock: boolean;
  readonly cases: Map<string, string>;
};

function selectGroup(report: CleanPrBlockingRatesReport, selector: PairedCleanBlockGroupSelector) {
  const key = groupKey(selector.corpusDigest, selector.configuration);
  const matches = report.groups.filter(
    (group) => groupKey(group.corpusDigest, group.configuration) === key,
  );
  if (matches.length !== 1) {
    throw new Error('Each paired group must select exactly one report group');
  }
  return matches[0]!;
}

function collectPullRequestsForGroup(
  evaluations: readonly GroupedReceiptInput[],
  mappings: readonly EvaluationCasePullRequestMapping[],
  targetGroupKey: string,
): Map<string, RunPrAggregate[]> {
  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, Configuration>();
  for (const { receipt, configuration } of evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    configurations.set(receipt.runId, configuration);
  }

  const completedResults = new Map<string, EvaluationCaseResult>();
  const groupRuns = new Set<string>();
  for (const [runId, receipt] of runs) {
    const configuration = configurations.get(runId);
    if (!configuration) continue;
    if (groupKey(receipt.corpusDigest, configuration) !== targetGroupKey) continue;
    if (receipt.outcome.status !== 'completed') continue;
    groupRuns.add(runId);
    for (const result of receipt.results) {
      completedResults.set(JSON.stringify([runId, result.caseId]), result);
    }
  }

  const byRunPr = new Map<string, RunPrAggregate>();
  for (const raw of mappings) {
    const mapping = JSON.parse(JSON.stringify(raw)) as EvaluationCasePullRequestMapping;
    if (!groupRuns.has(mapping.evaluationRunId)) continue;
    const result = completedResults.get(JSON.stringify([mapping.evaluationRunId, mapping.caseId]));
    if (!result) continue;
    const repository = normalizeRepository(mapping.repository);
    const runPrId = JSON.stringify([
      mapping.evaluationRunId,
      repository,
      mapping.pullRequestNumber,
    ]);
    const existing = byRunPr.get(runPrId);
    if (existing) {
      existing.clean = existing.clean && result.clean;
      existing.falseBlock = existing.falseBlock || result.falseBlock;
      existing.cases.set(mapping.caseId, result.headDigest);
    } else {
      byRunPr.set(runPrId, {
        runId: mapping.evaluationRunId,
        repository,
        pullRequestNumber: mapping.pullRequestNumber,
        clean: result.clean,
        falseBlock: result.falseBlock,
        cases: new Map([[mapping.caseId, result.headDigest]]),
      });
    }
  }

  const byPr = new Map<string, RunPrAggregate[]>();
  for (const entry of byRunPr.values()) {
    const key = prKey(entry.repository, entry.pullRequestNumber);
    const bucket = byPr.get(key) ?? [];
    bucket.push(entry);
    byPr.set(key, bucket);
  }
  return byPr;
}

function sameCaseCoverage(left: Map<string, string>, right: Map<string, string>): boolean {
  if (left.size !== right.size) return false;
  for (const [caseId, headDigest] of left) {
    if (right.get(caseId) !== headDigest) return false;
  }
  return true;
}

function reconcileSide(
  group: CleanPrBlockingRatesReport['groups'][number],
  pairedCleanPullRequests: number,
  pairedFalseBlockedPullRequests: number,
  excluded: readonly PairedCleanBlockExcludedPullRequest[],
): PairedCleanBlockSideReconciliation {
  let excludedCleanPullRequests = 0;
  let excludedCleanFalseBlockedPullRequests = 0;
  let excludedNonCleanPullRequests = 0;
  for (const row of excluded) {
    if (row.clean) {
      excludedCleanPullRequests += 1;
      if (row.falseBlock) excludedCleanFalseBlockedPullRequests += 1;
    } else {
      excludedNonCleanPullRequests += 1;
    }
  }
  const matchesCleanReport =
    pairedCleanPullRequests + excludedCleanPullRequests === group.cleanPullRequests &&
    excludedNonCleanPullRequests === group.excludedPullRequests &&
    pairedFalseBlockedPullRequests + excludedCleanFalseBlockedPullRequests ===
      group.falseBlockedPullRequests &&
    pairedCleanPullRequests + excluded.length ===
      group.cleanPullRequestCoverage.distinctPullRequests;

  return {
    cleanPullRequests: group.cleanPullRequests,
    excludedPullRequests: group.excludedPullRequests,
    falseBlockedPullRequests: group.falseBlockedPullRequests,
    cleanPullRequestFalseBlockRate: group.cleanPullRequestFalseBlockRate,
    cleanPullRequestFalseBlockRateStatus: group.cleanPullRequestFalseBlockRateStatus,
    pairedCleanPullRequests,
    pairedFalseBlockedPullRequests,
    excludedCleanPullRequests,
    excludedCleanFalseBlockedPullRequests,
    excludedNonCleanPullRequests,
    unmappedCases: group.cleanPullRequestCoverage.unmappedCases,
    coverage: group.cleanPullRequestCoverage,
    matchesCleanReport,
  };
}

/**
 * Offline report showing which comparable clean pull requests start or stop
 * false blocking between two versioned configurations. Reuses
 * {@link cleanPrBlockingRatesReport} for receipt/mapping validation and
 * per-side clean-PR totals, and applies the pairing membership rules of
 * `presetPairedQualityShift` (shared corpus, agent and preset pins; single
 * run per PR per group; identical case and headDigest coverage; normalized
 * repository identity). Does not apply thresholds, persist data, export from
 * the package root, or make claims about real-agent runs.
 */
export function pairedCleanBlockChanges(
  input: PairedCleanBlockChangesInput,
): PairedCleanBlockChangesReport {
  if (
    !input ||
    !Array.isArray(input.evaluations) ||
    !Array.isArray(input.mappings) ||
    !input.baseline ||
    !input.candidate
  ) {
    throw new Error('Invalid paired clean block changes input');
  }
  if (
    input.baseline.corpusDigest !== input.candidate.corpusDigest ||
    input.baseline.configuration.agent !== input.candidate.configuration.agent ||
    input.baseline.configuration.agentVersion !== input.candidate.configuration.agentVersion ||
    input.baseline.configuration.preset !== input.candidate.configuration.preset ||
    input.baseline.configuration.presetVersion !== input.candidate.configuration.presetVersion ||
    groupKey(input.baseline.corpusDigest, input.baseline.configuration) ===
      groupKey(input.candidate.corpusDigest, input.candidate.configuration)
  ) {
    throw new Error('Paired groups must share corpus, agent and preset pins');
  }

  const cleanReport = cleanPrBlockingRatesReport({
    evaluations: input.evaluations,
    mappings: input.mappings,
  });
  const baselineGroup = selectGroup(cleanReport, input.baseline);
  const candidateGroup = selectGroup(cleanReport, input.candidate);

  const baselinePrs = collectPullRequestsForGroup(
    input.evaluations,
    input.mappings,
    groupKey(input.baseline.corpusDigest, input.baseline.configuration),
  );
  const candidatePrs = collectPullRequestsForGroup(
    input.evaluations,
    input.mappings,
    groupKey(input.candidate.corpusDigest, input.candidate.configuration),
  );

  const both: PairedCleanBlockPullRequestIdentity[] = [];
  const neither: PairedCleanBlockPullRequestIdentity[] = [];
  const baselineOnly: PairedCleanBlockPullRequestIdentity[] = [];
  const candidateOnly: PairedCleanBlockPullRequestIdentity[] = [];
  const excludedBaseline: PairedCleanBlockExcludedPullRequest[] = [];
  const excludedCandidate: PairedCleanBlockExcludedPullRequest[] = [];
  let mixed = 0;
  let caseCoverageMismatch = 0;
  let unmatched = 0;
  let ambiguousRunMembership = 0;

  const keys = [...new Set([...baselinePrs.keys(), ...candidatePrs.keys()])].sort(compareStrings);
  for (const key of keys) {
    const leftRows = baselinePrs.get(key) ?? [];
    const rightRows = candidatePrs.get(key) ?? [];
    const representative = (leftRows[0] ?? rightRows[0])!;
    const identity: PairedCleanBlockPullRequestIdentity = {
      repository: representative.repository,
      pullRequestNumber: representative.pullRequestNumber,
    };

    const reason: PairedCleanBlockExclusionReason | undefined =
      leftRows.length > 1 || rightRows.length > 1
        ? 'ambiguous_run_membership'
        : leftRows.length === 0 || rightRows.length === 0
          ? 'no_matching_pull_request'
          : !sameCaseCoverage(leftRows[0]!.cases, rightRows[0]!.cases)
            ? 'case_coverage_mismatch'
            : !leftRows[0]!.clean || !rightRows[0]!.clean
              ? 'non_clean_pull_request'
              : undefined;

    if (reason) {
      if (reason === 'ambiguous_run_membership') ambiguousRunMembership += 1;
      else if (reason === 'no_matching_pull_request') unmatched += 1;
      else if (reason === 'case_coverage_mismatch') caseCoverageMismatch += 1;
      else mixed += 1;

      for (const row of leftRows) {
        excludedBaseline.push({
          ...identity,
          runId: row.runId,
          clean: row.clean,
          falseBlock: row.falseBlock,
          reason,
        });
      }
      for (const row of rightRows) {
        excludedCandidate.push({
          ...identity,
          runId: row.runId,
          clean: row.clean,
          falseBlock: row.falseBlock,
          reason,
        });
      }
      continue;
    }

    const leftBlocked = leftRows[0]!.falseBlock;
    const rightBlocked = rightRows[0]!.falseBlock;
    if (leftBlocked && rightBlocked) both.push(identity);
    else if (!leftBlocked && !rightBlocked) neither.push(identity);
    else if (leftBlocked) baselineOnly.push(identity);
    else candidateOnly.push(identity);
  }

  excludedBaseline.sort(compareExcluded);
  excludedCandidate.sort(compareExcluded);

  const comparable = both.length + neither.length + baselineOnly.length + candidateOnly.length;
  const pairedBaselineBlocked = both.length + baselineOnly.length;
  const pairedCandidateBlocked = both.length + candidateOnly.length;

  return {
    version: 1,
    baseline: input.baseline,
    candidate: input.candidate,
    counts: {
      comparable,
      both: both.length,
      neither: neither.length,
      baselineOnly: baselineOnly.length,
      candidateOnly: candidateOnly.length,
      mixed,
      caseCoverageMismatch,
      unmatched,
      ambiguousRunMembership,
    },
    transitions: {
      both,
      neither,
      baselineOnly,
      candidateOnly,
    },
    comparableRates:
      comparable > 0
        ? {
            baseline: pairedBaselineBlocked / comparable,
            candidate: pairedCandidateBlocked / comparable,
            status: 'measured',
          }
        : {
            baseline: null,
            candidate: null,
            status: 'not_measured',
          },
    excludedPullRequests: {
      baseline: excludedBaseline,
      candidate: excludedCandidate,
    },
    reconciliation: {
      baseline: reconcileSide(baselineGroup, comparable, pairedBaselineBlocked, excludedBaseline),
      candidate: reconcileSide(
        candidateGroup,
        comparable,
        pairedCandidateBlocked,
        excludedCandidate,
      ),
    },
  };
}
