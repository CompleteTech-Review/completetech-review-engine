import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import {
  cleanPrBlockingRatesReport,
  type CleanPrBlockingRatesReport,
} from './clean-pr-blocking-rates.js';
import { type GroupedReceiptInput } from './grouped-receipt-report.js';
import {
  presetPrFindingRatesReport,
  type PresetPrFindingRatesReport,
} from './preset-pr-finding-rates.js';

export type { EvaluationCasePullRequestMapping };

export interface CleanPrAdvisoryBreakdownInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface CleanPrAdvisoryBreakdown {
  noFalsePositivePullRequests: number;
  advisoryOnlyPullRequests: number;
  falseBlockedPullRequests: number;
  totalCleanPullRequests: number;
  excludedPullRequests: number;
  advisoryOnlyPullRequestRate: number | null;
  status: 'measured' | 'not_measured';
}

export interface CleanPrAdvisoryBreakdownReport {
  readonly version: 1;
  readonly groups: Array<
    CleanPrBlockingRatesReport['groups'][number] & {
      unmapped: PresetPrFindingRatesReport['groups'][number]['unmapped'];
      cleanPullRequestAdvisoryBreakdown: CleanPrAdvisoryBreakdown;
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
const runPullRequestIdentity = (runId: string, repository: string, pullRequestNumber: number) =>
  JSON.stringify([runId, repository.trim().toLowerCase(), pullRequestNumber]);

function snapshotInput(input: CleanPrAdvisoryBreakdownInput): CleanPrAdvisoryBreakdownInput {
  if (!input || !Array.isArray(input.evaluations) || !Array.isArray(input.mappings)) {
    throw new Error('Invalid clean PR advisory breakdown input');
  }
  const evaluations: GroupedReceiptInput[] = [];
  for (const entry of input.evaluations) {
    evaluationDocumentDigest(entry);
    evaluations.push(JSON.parse(JSON.stringify(entry)) as GroupedReceiptInput);
  }
  const mappings: EvaluationCasePullRequestMapping[] = [];
  for (const raw of input.mappings) {
    evaluationDocumentDigest(raw);
    mappings.push(JSON.parse(JSON.stringify(raw)) as EvaluationCasePullRequestMapping);
  }
  return { evaluations, mappings };
}

/**
 * Offline internal report breaking down fully clean, run-scoped mapped pull
 * requests into three mutually exclusive buckets: no false positives or block,
 * advisory false positives only, and any false block.
 *
 * Composes {@link cleanPrBlockingRatesReport} and {@link presetPrFindingRatesReport}
 * over one validated offline snapshot, reusing validated case results for `clean`
 * and `falseBlock` flags while keeping mixed PRs excluded, incomplete mappings
 * disclosed, and the existing clean PR denominator and measured/not_measured
 * statuses unchanged. Performs no I/O and is not exported from the package root.
 */
export function cleanPrAdvisoryBreakdownReport(
  input: CleanPrAdvisoryBreakdownInput,
): CleanPrAdvisoryBreakdownReport {
  const snapshot = snapshotInput(input);
  const blockingReport = cleanPrBlockingRatesReport(snapshot);
  const findingReport = presetPrFindingRatesReport(snapshot);

  const findingGroupsByKey = new Map<string, PresetPrFindingRatesReport['groups'][number]>();
  for (const group of findingReport.groups) {
    findingGroupsByKey.set(groupIdentity(group.corpusDigest, group.configuration), group);
  }

  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, GroupedReceiptInput['configuration']>();
  for (const { receipt, configuration } of snapshot.evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    configurations.set(receipt.runId, configuration);
  }

  const completedCases = new Map<string, EvaluationCaseResult>();
  const groupKeysByRun = new Map<string, string>();
  for (const [runId, receipt] of runs) {
    const configuration = configurations.get(runId);
    if (!configuration) continue;
    groupKeysByRun.set(runId, groupIdentity(receipt.corpusDigest, configuration));
    if (receipt.outcome.status === 'completed') {
      for (const result of receipt.results) {
        completedCases.set(caseIdentity(runId, result.caseId), result);
      }
    }
  }

  const prFlagsByGroup = new Map<
    string,
    Map<string, { clean: boolean; falseBlock: boolean; falsePositives: number }>
  >();
  for (const mapping of snapshot.mappings) {
    const groupKey = groupKeysByRun.get(mapping.evaluationRunId);
    const result = completedCases.get(caseIdentity(mapping.evaluationRunId, mapping.caseId));
    if (!groupKey || !result) continue;

    let groupPrs = prFlagsByGroup.get(groupKey);
    if (!groupPrs) {
      groupPrs = new Map();
      prFlagsByGroup.set(groupKey, groupPrs);
    }
    const prKey = runPullRequestIdentity(
      mapping.evaluationRunId,
      mapping.repository,
      mapping.pullRequestNumber,
    );
    const existing = groupPrs.get(prKey);
    if (existing) {
      existing.clean = existing.clean && result.clean;
      existing.falseBlock = existing.falseBlock || result.falseBlock;
      existing.falsePositives += result.falsePositives;
    } else {
      groupPrs.set(prKey, {
        clean: result.clean,
        falseBlock: result.falseBlock,
        falsePositives: result.falsePositives,
      });
    }
  }

  return {
    version: 1,
    groups: blockingReport.groups.map((blockingGroup) => {
      const groupKey = groupIdentity(blockingGroup.corpusDigest, blockingGroup.configuration);
      const findingGroup = findingGroupsByKey.get(groupKey);
      if (!findingGroup) {
        throw new Error('Clean PR advisory breakdown reconciliation mismatch');
      }

      const findingPrsByKey = new Map<
        string,
        PresetPrFindingRatesReport['groups'][number]['pullRequests'][number]
      >();
      for (const pr of findingGroup.pullRequests) {
        findingPrsByKey.set(
          runPullRequestIdentity(pr.runId, pr.repository, pr.pullRequestNumber),
          pr,
        );
      }

      const groupPrs = prFlagsByGroup.get(groupKey);
      let noFalsePositivePullRequests = 0;
      let advisoryOnlyPullRequests = 0;
      let falseBlockedPullRequests = 0;
      let excludedPullRequests = 0;

      if (groupPrs) {
        for (const [prKey, flags] of groupPrs) {
          const findingPr = findingPrsByKey.get(prKey);
          if (!findingPr || findingPr.falsePositives !== flags.falsePositives) {
            throw new Error('Clean PR advisory breakdown reconciliation mismatch');
          }
          if (!flags.clean) {
            excludedPullRequests += 1;
            continue;
          }
          if (flags.falseBlock) {
            falseBlockedPullRequests += 1;
          } else if (findingPr.falsePositives > 0) {
            advisoryOnlyPullRequests += 1;
          } else {
            noFalsePositivePullRequests += 1;
          }
        }
      }

      const totalCleanPullRequests =
        noFalsePositivePullRequests + advisoryOnlyPullRequests + falseBlockedPullRequests;

      if (
        totalCleanPullRequests !== blockingGroup.cleanPullRequests ||
        falseBlockedPullRequests !== blockingGroup.falseBlockedPullRequests ||
        excludedPullRequests !== blockingGroup.excludedPullRequests
      ) {
        throw new Error('Clean PR advisory breakdown reconciliation mismatch');
      }

      const status = blockingGroup.cleanPullRequestFalseBlockRateStatus;
      const advisoryOnlyPullRequestRate =
        status === 'measured' ? advisoryOnlyPullRequests / blockingGroup.cleanPullRequests : null;

      return {
        ...blockingGroup,
        unmapped: findingGroup.unmapped,
        cleanPullRequestAdvisoryBreakdown: {
          noFalsePositivePullRequests,
          advisoryOnlyPullRequests,
          falseBlockedPullRequests,
          totalCleanPullRequests,
          excludedPullRequests,
          advisoryOnlyPullRequestRate,
          status,
        },
      };
    }),
  };
}
