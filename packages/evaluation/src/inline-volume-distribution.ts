import type { EvaluationReceipt } from '@ctr/db';
import {
  captureMappedInlineCommentsInput,
  mappedInlineCommentsReportFromSnapshot,
  type MappedInlineCommentsInput,
  type MappedInlineCommentsReport,
} from './mapped-inline-comments.js';

export interface InlineVolumeDistributionReport {
  readonly version: 1;
  readonly groups: Array<
    MappedInlineCommentsReport['groups'][number] & {
      inlineVolumeDistribution: {
        reviews: number;
        frequencies: Array<{ inlineComments: number; reviews: number }>;
        maximum: {
          inlineComments: number;
          pullRequests: Array<{
            evaluationRunId: string;
            repository: string;
            pullRequestNumber: number;
          }>;
        };
      } | null;
      inlineVolumeDistributionStatus: 'measured' | 'not_measured';
    }
  >;
}

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const groupIdentity = (
  receipt: EvaluationReceipt,
  configuration: MappedInlineCommentsInput['evaluations'][number]['configuration'],
) =>
  JSON.stringify([
    receipt.corpusDigest,
    configuration.agent,
    configuration.agentVersion,
    configuration.preset,
    configuration.presetVersion,
    configuration.model,
    configuration.modelVersion,
  ]);

/**
 * Adds a per-PR inline volume frequency table to the validated mapped report.
 * Counts are grouped by exact corpus and versioned configuration, and repeated
 * receipt records follow mappedInlineCommentsReport's replay deduplication.
 */
export function inlineVolumeDistributionReport(
  input: MappedInlineCommentsInput,
): InlineVolumeDistributionReport {
  const snapshot = captureMappedInlineCommentsInput(input);
  const base = mappedInlineCommentsReportFromSnapshot(snapshot);
  const seenRuns = new Set<string>();
  const runData = new Map<
    string,
    {
      receipt: EvaluationReceipt;
      configuration: MappedInlineCommentsInput['evaluations'][number]['configuration'];
    }
  >();
  for (const { receipt, configuration } of snapshot.evaluations) {
    if (seenRuns.has(receipt.runId)) continue;
    seenRuns.add(receipt.runId);
    runData.set(receipt.runId, { receipt, configuration });
  }

  const reviews = new Map<
    string,
    {
      groupKey: string;
      count: number;
      identity: { evaluationRunId: string; repository: string; pullRequestNumber: number };
    }
  >();
  const mappedCases = new Set<string>();
  for (const mapping of snapshot.mappings) {
    const run = runData.get(mapping.evaluationRunId);
    if (!run || run.receipt.outcome.status !== 'completed') continue;
    const normalizedRepository = mapping.repository.trim().toLowerCase();
    const reviewKey = JSON.stringify([
      mapping.evaluationRunId,
      normalizedRepository,
      mapping.pullRequestNumber,
    ]);
    const review = reviews.get(reviewKey) ?? {
      groupKey: groupIdentity(run.receipt, run.configuration),
      count: 0,
      identity: {
        evaluationRunId: mapping.evaluationRunId,
        repository: normalizedRepository,
        pullRequestNumber: mapping.pullRequestNumber,
      },
    };
    reviews.set(reviewKey, review);
    const result = run.receipt.results.find((item) => item.caseId === mapping.caseId);
    if (!result || mappedCases.has(caseIdentity(mapping.evaluationRunId, mapping.caseId))) continue;
    mappedCases.add(caseIdentity(mapping.evaluationRunId, mapping.caseId));
    review.count += result.inlineComments;
  }

  const countsByGroup = new Map<string, Array<{ key: string; count: number }>>();
  const reviewIdentities = new Map<
    string,
    { evaluationRunId: string; repository: string; pullRequestNumber: number }
  >();
  for (const [reviewKey, review] of reviews) {
    const entries = countsByGroup.get(review.groupKey) ?? [];
    entries.push({ key: reviewKey, count: review.count });
    countsByGroup.set(review.groupKey, entries);
    reviewIdentities.set(reviewKey, review.identity);
  }

  return {
    version: 1,
    groups: base.groups.map((group) => {
      const key = JSON.stringify([
        group.corpusDigest,
        group.configuration.agent,
        group.configuration.agentVersion,
        group.configuration.preset,
        group.configuration.presetVersion,
        group.configuration.model,
        group.configuration.modelVersion,
      ]);
      const rows = countsByGroup.get(key) ?? [];
      if (!group.inlineCommentCoverage.complete) {
        return {
          ...group,
          inlineVolumeDistribution: null,
          inlineVolumeDistributionStatus: 'not_measured' as const,
        };
      }
      const frequencies = new Map<number, number>();
      let maximum = -Infinity;
      for (const row of rows) {
        frequencies.set(row.count, (frequencies.get(row.count) ?? 0) + 1);
        maximum = Math.max(maximum, row.count);
      }
      return {
        ...group,
        inlineVolumeDistribution: {
          reviews: rows.length,
          frequencies: [...frequencies.entries()]
            .sort(([a], [b]) => a - b)
            .map(([inlineComments, reviews]) => ({ inlineComments, reviews })),
          maximum: {
            inlineComments: maximum,
            pullRequests: rows
              .filter((row) => row.count === maximum)
              .map((row) => reviewIdentities.get(row.key)!)
              .sort((a, b) =>
                a.evaluationRunId < b.evaluationRunId
                  ? -1
                  : a.evaluationRunId > b.evaluationRunId
                    ? 1
                    : a.repository < b.repository
                      ? -1
                      : a.repository > b.repository
                        ? 1
                        : a.pullRequestNumber - b.pullRequestNumber,
              ),
          },
        },
        inlineVolumeDistributionStatus: 'measured' as const,
      };
    }),
  };
}
