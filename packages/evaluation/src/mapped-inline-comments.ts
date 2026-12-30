import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

export type { EvaluationCasePullRequestMapping };

export interface MappedInlineCommentsInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface MappedInlineCommentsReport {
  readonly version: 1;
  readonly groups: Array<
    GroupedReceiptReport['groups'][number] & {
      inlineCommentCoverage: {
        completedCases: number;
        mappedCases: number;
        unmappedCases: number;
        distinctPullRequests: number;
        complete: boolean;
      };
      totalInlineComments: number;
      inlineCommentsPerMappedPr: number | null;
      inlineCommentsPerMappedPrStatus: 'measured' | 'not_measured';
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
 * Offline report of actual inline comments per mapped pull request per completed
 * run for each corpus and versioned agent, preset and model group. Reuses
 * {@link groupedReceiptReport} for receipt validation and replay deduplication
 * and {@link EvaluationCasePullRequestMapping} for caller-trusted, same-tenant
 * case-to-PR mappings. Does not modify case-based metrics, cost or live
 * reporting, and performs no I/O.
 */
export function mappedInlineCommentsReport(
  input: MappedInlineCommentsInput,
): MappedInlineCommentsReport {
  if (!input || !Array.isArray(input.evaluations) || !Array.isArray(input.mappings)) {
    throw new Error('Invalid mapped inline comments input');
  }

  const base = groupedReceiptReport(input.evaluations);

  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, GroupedReceiptInput['configuration']>();
  for (const { receipt, configuration } of input.evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    configurations.set(receipt.runId, configuration);
  }

  const completedCases = new Set<string>();
  const groupKeysByRun = new Map<string, string>();
  const buckets = new Map<
    string,
    {
      completedCases: number;
      mappedCases: number;
      totalInlineComments: number;
      pullRequests: Set<string>;
    }
  >();

  for (const group of base.groups) {
    buckets.set(groupIdentity(group.corpusDigest, group.configuration), {
      completedCases: 0,
      mappedCases: 0,
      totalInlineComments: 0,
      pullRequests: new Set(),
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
        completedCases.add(caseIdentity(runId, result.caseId));
        if (bucket) {
          bucket.completedCases += 1;
          bucket.totalInlineComments += result.inlineComments;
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
    if (
      !receipt ||
      receipt.outcome.status !== 'completed' ||
      !completedCases.has(key) ||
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
      bucket.pullRequests.add(
        runPullRequestIdentity(
          mapping.evaluationRunId,
          mapping.repository,
          mapping.pullRequestNumber,
        ),
      );
    }
  }

  return {
    version: 1,
    groups: base.groups.map((group) => {
      const bucket = buckets.get(groupIdentity(group.corpusDigest, group.configuration)) ?? {
        completedCases: 0,
        mappedCases: 0,
        totalInlineComments: 0,
        pullRequests: new Set<string>(),
      };
      const unmappedCases = bucket.completedCases - bucket.mappedCases;
      const distinctPullRequests = bucket.pullRequests.size;
      const complete =
        bucket.completedCases > 0 &&
        bucket.mappedCases === bucket.completedCases &&
        distinctPullRequests > 0;
      return {
        ...group,
        inlineCommentCoverage: {
          completedCases: bucket.completedCases,
          mappedCases: bucket.mappedCases,
          unmappedCases,
          distinctPullRequests,
          complete,
        },
        totalInlineComments: bucket.totalInlineComments,
        inlineCommentsPerMappedPr: complete
          ? bucket.totalInlineComments / distinctPullRequests
          : null,
        inlineCommentsPerMappedPrStatus: complete
          ? ('measured' as const)
          : ('not_measured' as const),
      };
    }),
  };
}
