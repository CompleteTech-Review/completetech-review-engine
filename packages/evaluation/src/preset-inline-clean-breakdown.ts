import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { isProxy } from 'node:util/types';
import {
  mappedInlineCommentsReport,
  type EvaluationCasePullRequestMapping,
  type MappedInlineCommentsInput,
  type MappedInlineCommentsReport,
} from './mapped-inline-comments.js';

export type InlinePullRequestClass = 'clean' | 'seeded' | 'mixed';

export interface InlineClassBreakdown {
  readonly pullRequests: number;
  readonly totalInlineComments: number;
  readonly inlineCommentsPerPr: number | null;
  readonly status: 'measured' | 'not_measured';
}

export interface PresetInlineCleanBreakdownReport {
  readonly version: 1;
  readonly groups: Array<
    MappedInlineCommentsReport['groups'][number] & {
      inlineCommentsByClass: Record<InlinePullRequestClass, InlineClassBreakdown> | null;
      inlineCommentsByClassStatus: 'measured' | 'not_measured';
    }
  >;
}

const MAX_EVALUATIONS = 10_000;
const MAX_CASES_PER_RECEIPT = 32;
const MAX_MAPPINGS = MAX_EVALUATIONS * MAX_CASES_PER_RECEIPT;

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const groupIdentity = (
  corpusDigest: string,
  configuration: MappedInlineCommentsInput['evaluations'][number]['configuration'],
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
const runPullRequestIdentity = (runId: string, repository: string, pullRequestNumber: number) =>
  JSON.stringify([runId, repository.trim().toLowerCase(), pullRequestNumber]);

function readOwnDataProperty(target: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
    throw new Error('Invalid mapped inline comments input');
  }
  return descriptor.value;
}

function snapshotEntries<T>(value: unknown, maxLength: number): T[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    value.length > maxLength ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid mapped inline comments input');
  }

  const snapshot: T[] = [];
  for (let index = 0; index < value.length; index++) {
    const entry = readOwnDataProperty(value, String(index));
    evaluationDocumentDigest(entry);
    snapshot.push(JSON.parse(JSON.stringify(entry)) as T);
  }
  return snapshot;
}

function classifyPullRequest(hasClean: boolean, hasSeeded: boolean): InlinePullRequestClass {
  if (hasClean && hasSeeded) return 'mixed';
  return hasClean ? 'clean' : 'seeded';
}

function toBreakdown(pullRequests: number, totalInlineComments: number): InlineClassBreakdown {
  return {
    pullRequests,
    totalInlineComments,
    inlineCommentsPerPr: pullRequests > 0 ? totalInlineComments / pullRequests : null,
    status: pullRequests > 0 ? 'measured' : 'not_measured',
  };
}

/**
 * Offline breakdown of inline comment volume by PR class (`clean`, `seeded`, or
 * `mixed`) within each corpus and versioned agent, preset and model group.
 * Composes {@link mappedInlineCommentsReport} for receipt validation, replay
 * deduplication, case-to-PR mapping validation and coverage semantics. Each
 * `(evaluationRunId, normalized repository, pullRequestNumber)` is classified
 * once, preserving the existing per-run PR denominator rules. Performs no I/O.
 */
export function presetInlineCleanBreakdownReport(
  input: MappedInlineCommentsInput,
): PresetInlineCleanBreakdownReport {
  if (!input || typeof input !== 'object' || Array.isArray(input) || isProxy(input)) {
    throw new Error('Invalid mapped inline comments input');
  }

  const evaluations = snapshotEntries<MappedInlineCommentsInput['evaluations'][number]>(
    readOwnDataProperty(input, 'evaluations'),
    MAX_EVALUATIONS,
  );
  const mappings = snapshotEntries<EvaluationCasePullRequestMapping>(
    readOwnDataProperty(input, 'mappings'),
    MAX_MAPPINGS,
  );

  const base = mappedInlineCommentsReport({ evaluations, mappings });

  const runs = new Map<string, EvaluationReceipt>();
  const groupKeysByRun = new Map<string, string>();
  const resultsByCase = new Map<string, EvaluationReceipt['results'][number]>();
  for (const { receipt, configuration } of evaluations) {
    if (runs.has(receipt.runId)) continue;
    runs.set(receipt.runId, receipt);
    groupKeysByRun.set(receipt.runId, groupIdentity(receipt.corpusDigest, configuration));
    if (receipt.outcome.status !== 'completed') continue;
    for (const result of receipt.results) {
      resultsByCase.set(caseIdentity(receipt.runId, result.caseId), result);
    }
  }

  const pullRequests = new Map<
    string,
    {
      groupKey: string;
      inlineComments: number;
      hasClean: boolean;
      hasSeeded: boolean;
    }
  >();

  for (const mapping of mappings) {
    const groupKey = groupKeysByRun.get(mapping.evaluationRunId);
    const result = resultsByCase.get(caseIdentity(mapping.evaluationRunId, mapping.caseId));
    if (!groupKey || !result) continue;
    const prKey = runPullRequestIdentity(
      mapping.evaluationRunId,
      mapping.repository,
      mapping.pullRequestNumber,
    );
    const entry = pullRequests.get(prKey) ?? {
      groupKey,
      inlineComments: 0,
      hasClean: false,
      hasSeeded: false,
    };
    entry.inlineComments += result.inlineComments;
    entry.hasClean = entry.hasClean || result.clean;
    entry.hasSeeded = entry.hasSeeded || !result.clean;
    pullRequests.set(prKey, entry);
  }

  const classTotalsByGroup = new Map<
    string,
    Record<InlinePullRequestClass, { pullRequests: number; totalInlineComments: number }>
  >();
  for (const entry of pullRequests.values()) {
    const totals = classTotalsByGroup.get(entry.groupKey) ?? {
      clean: { pullRequests: 0, totalInlineComments: 0 },
      seeded: { pullRequests: 0, totalInlineComments: 0 },
      mixed: { pullRequests: 0, totalInlineComments: 0 },
    };
    const prClass = classifyPullRequest(entry.hasClean, entry.hasSeeded);
    totals[prClass].pullRequests += 1;
    totals[prClass].totalInlineComments += entry.inlineComments;
    classTotalsByGroup.set(entry.groupKey, totals);
  }

  return {
    version: 1,
    groups: base.groups.map((group) => {
      if (!group.inlineCommentCoverage.complete) {
        return {
          ...group,
          inlineCommentsByClass: null,
          inlineCommentsByClassStatus: 'not_measured' as const,
        };
      }
      const key = groupIdentity(group.corpusDigest, group.configuration);
      const totals = classTotalsByGroup.get(key) ?? {
        clean: { pullRequests: 0, totalInlineComments: 0 },
        seeded: { pullRequests: 0, totalInlineComments: 0 },
        mixed: { pullRequests: 0, totalInlineComments: 0 },
      };
      return {
        ...group,
        inlineCommentsByClass: {
          clean: toBreakdown(totals.clean.pullRequests, totals.clean.totalInlineComments),
          seeded: toBreakdown(totals.seeded.pullRequests, totals.seeded.totalInlineComments),
          mixed: toBreakdown(totals.mixed.pullRequests, totals.mixed.totalInlineComments),
        },
        inlineCommentsByClassStatus: 'measured' as const,
      };
    }),
  };
}
