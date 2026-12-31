import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

export type { EvaluationCasePullRequestMapping };

export interface CleanPrBlockingRatesInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface CleanPrBlockingRatesReport {
  readonly version: 1;
  readonly groups: Array<
    GroupedReceiptReport['groups'][number] & {
      cleanPullRequestCoverage: {
        completedCases: number;
        mappedCases: number;
        unmappedCases: number;
        distinctPullRequests: number;
        complete: boolean;
      };
      cleanPullRequests: number;
      excludedPullRequests: number;
      falseBlockedPullRequests: number;
      cleanPullRequestFalseBlockRate: number | null;
      cleanPullRequestFalseBlockRateStatus: 'measured' | 'not_measured';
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

/**
 * Offline report of false-block rates at the mapped pull request level alongside
 * the existing clean-case metrics for each corpus and versioned agent, preset
 * and model group. Reuses {@link groupedReceiptReport} for receipt validation
 * and replay deduplication and {@link EvaluationCasePullRequestMapping} for
 * caller-trusted, same-tenant case-to-PR mappings. Within a pinned group, a
 * mapped PR is clean only if every associated case is clean, and it is counted
 * once when any of those cases false-blocks. Does not modify published metrics,
 * cost or live reporting, and performs no I/O.
 */
export function cleanPrBlockingRatesReport(
  input: CleanPrBlockingRatesInput,
): CleanPrBlockingRatesReport {
  if (!input || !Array.isArray(input.evaluations) || !Array.isArray(input.mappings)) {
    throw new Error('Invalid clean PR blocking rates input');
  }

  const base = groupedReceiptReport(input.evaluations);

  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, GroupedReceiptInput['configuration']>();
  for (const { receipt, configuration } of input.evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    configurations.set(receipt.runId, configuration);
  }

  const completedCases = new Map<string, EvaluationCaseResult>();
  const groupKeysByRun = new Map<string, string>();
  const buckets = new Map<
    string,
    {
      completedCases: number;
      mappedCases: number;
      pullRequests: Map<string, { clean: boolean; falseBlock: boolean }>;
    }
  >();

  for (const group of base.groups) {
    buckets.set(groupIdentity(group.corpusDigest, group.configuration), {
      completedCases: 0,
      mappedCases: 0,
      pullRequests: new Map(),
    });
  }

  for (const [runId, receipt] of runs) {
    const configuration = configurations.get(runId);
    if (!configuration) continue;
    const groupKey = groupIdentity(receipt.corpusDigest, configuration);
    groupKeysByRun.set(runId, groupKey);
    const bucket = buckets.get(groupKey);
    if (receipt.outcome.status === 'completed') {
      for (const result of receipt.results) {
        completedCases.set(caseIdentity(runId, result.caseId), result);
        if (bucket) {
          bucket.completedCases += 1;
        }
      }
    }
  }

  const seenMappings = new Set<string>();
  for (const raw of input.mappings) {
    evaluationDocumentDigest(raw);
    const mapping = JSON.parse(JSON.stringify(raw)) as EvaluationCasePullRequestMapping;
    const key = caseIdentity(mapping.evaluationRunId, mapping.caseId);
    const receipt = runs.get(mapping.evaluationRunId);
    const configuration = configurations.get(mapping.evaluationRunId);
    const result = completedCases.get(key);
    if (
      !receipt ||
      receipt.outcome.status !== 'completed' ||
      !result ||
      seenMappings.has(key) ||
      typeof mapping.repository !== 'string' ||
      !mapping.repository.trim() ||
      !Number.isSafeInteger(mapping.pullRequestNumber) ||
      mapping.pullRequestNumber < 1 ||
      mapping.preset !== configuration?.preset
    ) {
      throw new Error('Invalid evaluation case pull-request mapping');
    }
    seenMappings.add(key);
    const groupKey = groupKeysByRun.get(mapping.evaluationRunId);
    const bucket = groupKey ? buckets.get(groupKey) : undefined;
    if (bucket) {
      bucket.mappedCases += 1;
      const prKey = runPullRequestIdentity(
        mapping.evaluationRunId,
        mapping.repository,
        mapping.pullRequestNumber,
      );
      const existing = bucket.pullRequests.get(prKey);
      if (existing) {
        existing.clean = existing.clean && result.clean;
        existing.falseBlock = existing.falseBlock || result.falseBlock;
      } else {
        bucket.pullRequests.set(prKey, {
          clean: result.clean,
          falseBlock: result.falseBlock,
        });
      }
    }
  }

  return {
    version: 1,
    groups: base.groups.map((group) => {
      const bucket = buckets.get(groupIdentity(group.corpusDigest, group.configuration)) ?? {
        completedCases: 0,
        mappedCases: 0,
        pullRequests: new Map<string, { clean: boolean; falseBlock: boolean }>(),
      };
      const unmappedCases = bucket.completedCases - bucket.mappedCases;
      const distinctPullRequests = bucket.pullRequests.size;
      const complete =
        bucket.completedCases > 0 &&
        bucket.mappedCases === bucket.completedCases &&
        distinctPullRequests > 0;

      let cleanPullRequests = 0;
      let excludedPullRequests = 0;
      let falseBlockedPullRequests = 0;
      for (const pr of bucket.pullRequests.values()) {
        if (pr.clean) {
          cleanPullRequests += 1;
          if (pr.falseBlock) {
            falseBlockedPullRequests += 1;
          }
        } else {
          excludedPullRequests += 1;
        }
      }

      const measured = complete && cleanPullRequests > 0;
      return {
        ...group,
        cleanPullRequestCoverage: {
          completedCases: bucket.completedCases,
          mappedCases: bucket.mappedCases,
          unmappedCases,
          distinctPullRequests,
          complete,
        },
        cleanPullRequests,
        excludedPullRequests,
        falseBlockedPullRequests,
        cleanPullRequestFalseBlockRate: measured
          ? falseBlockedPullRequests / cleanPullRequests
          : null,
        cleanPullRequestFalseBlockRateStatus: measured
          ? ('measured' as const)
          : ('not_measured' as const),
      };
    }),
  };
}
