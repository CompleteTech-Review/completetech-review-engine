import { evaluationDocumentDigest, type EvaluationCaseResult } from '@ctr/db';
import {
  cleanPrBlockingRatesReport,
  type CleanPrBlockingRatesInput,
  type CleanPrBlockingRatesReport,
} from './clean-pr-blocking-rates.js';

export type CleanBlockRecurrenceClassification =
  'always_blocked' | 'sometimes_blocked' | 'never_blocked' | 'single_observation' | 'excluded';

export interface CleanBlockRecurrencePullRequest {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly observedRuns: number;
  readonly cleanRuns: number;
  readonly falseBlockedRuns: number;
  readonly classification: CleanBlockRecurrenceClassification;
}

export interface CleanBlockRecurrenceSummary {
  readonly status: 'measured' | 'not_measured';
  readonly distinctPullRequests: number | null;
  readonly alwaysBlockedPullRequests: number | null;
  readonly sometimesBlockedPullRequests: number | null;
  readonly neverBlockedPullRequests: number | null;
  readonly singleObservationPullRequests: number | null;
  readonly excludedPullRequests: number | null;
  readonly pullRequests: readonly CleanBlockRecurrencePullRequest[];
}

export interface CleanBlockRecurrenceReport {
  readonly version: 1;
  readonly groups: Array<
    CleanPrBlockingRatesReport['groups'][number] & {
      cleanBlockRecurrence: CleanBlockRecurrenceSummary;
    }
  >;
}

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const groupIdentity = (
  corpusDigest: string,
  configuration: CleanPrBlockingRatesInput['evaluations'][number]['configuration'],
) =>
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
const pullRequestIdentity = (repository: string, pullRequestNumber: number) =>
  JSON.stringify([repository, pullRequestNumber]);

const withheldSummary = (): CleanBlockRecurrenceSummary => ({
  status: 'not_measured',
  distinctPullRequests: null,
  alwaysBlockedPullRequests: null,
  sometimesBlockedPullRequests: null,
  neverBlockedPullRequests: null,
  singleObservationPullRequests: null,
  excludedPullRequests: null,
  pullRequests: [],
});

/**
 * Offline, package-private report showing whether false blocks recur for the
 * same clean pull request across repeated completed runs within each pinned
 * evaluation group. Reuses {@link cleanPrBlockingRatesReport} for validation,
 * replay deduplication, mapping coverage checks and per-run denominators.
 * Never compares presets, replaces published rates or performs I/O.
 */
export function cleanBlockRecurrenceReport(
  input: CleanPrBlockingRatesInput,
): CleanBlockRecurrenceReport {
  if (!input || !Array.isArray(input.evaluations) || !Array.isArray(input.mappings)) {
    throw new Error('Invalid clean PR blocking rates input');
  }
  const rawEvaluations = input.evaluations;
  const rawMappings = input.mappings;
  if (rawEvaluations.length > 10000) {
    throw new Error('Invalid report input');
  }

  // Snapshot inputs once so accessors or mutations cannot diverge between
  // validation in cleanPrBlockingRatesReport and cross-run grouping below.
  const evaluations = rawEvaluations.map((entry) => {
    evaluationDocumentDigest(entry);
    return JSON.parse(JSON.stringify(entry)) as CleanPrBlockingRatesInput['evaluations'][number];
  });
  const mappings = rawMappings.map((entry) => {
    evaluationDocumentDigest(entry);
    return JSON.parse(JSON.stringify(entry)) as CleanPrBlockingRatesInput['mappings'][number];
  });
  const base = cleanPrBlockingRatesReport({ evaluations, mappings });

  const runs = new Map<
    string,
    {
      corpusDigest: string;
      status: string;
      results: readonly EvaluationCaseResult[];
      groupKey: string;
    }
  >();
  for (const { receipt, configuration } of evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, {
      corpusDigest: receipt.corpusDigest,
      status: receipt.outcome.status,
      results: receipt.results,
      groupKey: groupIdentity(receipt.corpusDigest, configuration),
    });
  }

  const completedCases = new Map<string, EvaluationCaseResult>();
  const runGroupKeys = new Map<string, string>();
  for (const [runId, run] of runs) {
    runGroupKeys.set(runId, run.groupKey);
    if (run.status === 'completed') {
      for (const result of run.results) {
        completedCases.set(caseIdentity(runId, result.caseId), result);
      }
    }
  }

  interface PullRequestObservationBucket {
    repository: string;
    pullRequestNumber: number;
    observationsByRun: Map<string, { clean: boolean; falseBlock: boolean }>;
  }

  const groupBuckets = new Map<string, Map<string, PullRequestObservationBucket>>();
  for (const group of base.groups) {
    groupBuckets.set(groupIdentity(group.corpusDigest, group.configuration), new Map());
  }

  for (const mapping of mappings) {
    const groupKey = runGroupKeys.get(mapping.evaluationRunId);
    const result = completedCases.get(caseIdentity(mapping.evaluationRunId, mapping.caseId));
    if (!groupKey || !result) continue;
    const prBuckets = groupBuckets.get(groupKey);
    if (!prBuckets) continue;

    const repository = normalizeRepository(mapping.repository);
    const prKey = pullRequestIdentity(repository, mapping.pullRequestNumber);
    let prBucket = prBuckets.get(prKey);
    if (!prBucket) {
      prBucket = {
        repository,
        pullRequestNumber: mapping.pullRequestNumber,
        observationsByRun: new Map(),
      };
      prBuckets.set(prKey, prBucket);
    }

    const existing = prBucket.observationsByRun.get(mapping.evaluationRunId);
    if (existing) {
      existing.clean = existing.clean && result.clean;
      existing.falseBlock = existing.falseBlock || result.falseBlock;
    } else {
      prBucket.observationsByRun.set(mapping.evaluationRunId, {
        clean: result.clean,
        falseBlock: result.falseBlock,
      });
    }
  }

  return {
    version: 1,
    groups: base.groups.map((group) => {
      if (!group.cleanPullRequestCoverage.complete) {
        return {
          ...group,
          cleanBlockRecurrence: withheldSummary(),
        };
      }

      const prBuckets = groupBuckets.get(groupIdentity(group.corpusDigest, group.configuration));
      const sortedBuckets = prBuckets
        ? [...prBuckets.values()].sort((a, b) =>
            a.repository < b.repository
              ? -1
              : a.repository > b.repository
                ? 1
                : a.pullRequestNumber - b.pullRequestNumber,
          )
        : [];

      let alwaysBlockedPullRequests = 0;
      let sometimesBlockedPullRequests = 0;
      let neverBlockedPullRequests = 0;
      let singleObservationPullRequests = 0;
      let excludedPullRequests = 0;

      const pullRequests: CleanBlockRecurrencePullRequest[] = sortedBuckets.map((bucket) => {
        const observedRuns = bucket.observationsByRun.size;
        let cleanRuns = 0;
        let falseBlockedRuns = 0;
        for (const observation of bucket.observationsByRun.values()) {
          if (observation.clean) {
            cleanRuns += 1;
            if (observation.falseBlock) {
              falseBlockedRuns += 1;
            }
          }
        }

        let classification: CleanBlockRecurrenceClassification;
        if (cleanRuns < observedRuns) {
          classification = 'excluded';
          excludedPullRequests += 1;
        } else if (observedRuns === 1) {
          classification = 'single_observation';
          singleObservationPullRequests += 1;
        } else if (falseBlockedRuns === observedRuns) {
          classification = 'always_blocked';
          alwaysBlockedPullRequests += 1;
        } else if (falseBlockedRuns === 0) {
          classification = 'never_blocked';
          neverBlockedPullRequests += 1;
        } else {
          classification = 'sometimes_blocked';
          sometimesBlockedPullRequests += 1;
        }

        return {
          repository: bucket.repository,
          pullRequestNumber: bucket.pullRequestNumber,
          observedRuns,
          cleanRuns,
          falseBlockedRuns,
          classification,
        };
      });

      return {
        ...group,
        cleanBlockRecurrence: {
          status: 'measured',
          distinctPullRequests: pullRequests.length,
          alwaysBlockedPullRequests,
          sometimesBlockedPullRequests,
          neverBlockedPullRequests,
          singleObservationPullRequests,
          excludedPullRequests,
          pullRequests,
        },
      };
    }),
  };
}
