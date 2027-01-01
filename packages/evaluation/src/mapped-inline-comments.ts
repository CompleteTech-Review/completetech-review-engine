import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { isProxy } from 'node:util/types';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import {
  groupedReceiptReport,
  type GroupedReceiptInput,
  type GroupedReceiptReport,
} from './grouped-receipt-report.js';

export type { EvaluationCasePullRequestMapping };

const MAX_EVALUATIONS = 10_000;
const MAX_CASES_PER_RECEIPT = 32;
const MAX_MAPPINGS = MAX_EVALUATIONS * MAX_CASES_PER_RECEIPT;

export interface MappedInlineCommentsInput {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface MappedInlineCommentsSnapshot {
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

/**
 * Captures and validates plain, bounded snapshots of `evaluations` and
 * `mappings` once so callers computing derived reports share the exact same
 * validated batch without re-reading or re-iterating caller-owned arrays.
 */
export function captureMappedInlineCommentsInput(
  input: MappedInlineCommentsInput,
): MappedInlineCommentsSnapshot {
  if (!input || typeof input !== 'object' || Array.isArray(input) || isProxy(input)) {
    throw new Error('Invalid mapped inline comments input');
  }

  const evaluations = snapshotEntries<GroupedReceiptInput>(
    readOwnDataProperty(input, 'evaluations'),
    MAX_EVALUATIONS,
  );
  const mappings = snapshotEntries<EvaluationCasePullRequestMapping>(
    readOwnDataProperty(input, 'mappings'),
    MAX_MAPPINGS,
  );

  return { evaluations, mappings };
}

/**
 * Computes the mapped inline comments report from a snapshot previously
 * captured by {@link captureMappedInlineCommentsInput}.
 */
export function mappedInlineCommentsReportFromSnapshot(
  snapshot: MappedInlineCommentsSnapshot,
): MappedInlineCommentsReport {
  const { evaluations, mappings } = snapshot;

  const base = groupedReceiptReport(evaluations);

  const runs = new Map<string, EvaluationReceipt>();
  const configurations = new Map<string, GroupedReceiptInput['configuration']>();
  for (const { receipt, configuration } of evaluations) {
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
  for (const mapping of mappings) {
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
      throw new Error('Invalid evaluation case pull-request mapping');
    }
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
  return mappedInlineCommentsReportFromSnapshot(captureMappedInlineCommentsInput(input));
}
