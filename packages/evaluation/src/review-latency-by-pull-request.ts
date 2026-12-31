import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { isProxy } from 'node:util/types';
import type { EvaluationCasePullRequestMapping } from './baseline-cost-evidence.js';
import {
  firstReviewPresetEvidence,
  type FirstReviewPresetEvidenceInput,
  type FirstReviewPresetEvidenceReport,
  type SyntheticReviewAdmission,
  type VerifiedReviewPublication,
} from './first-review-preset-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface ReviewLatencyByPullRequestInput extends FirstReviewPresetEvidenceInput {
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
}

export interface PullRequestEarliestVerifiedReview {
  readonly runId: string;
  readonly caseId: string;
  readonly headDigest: string;
  readonly receiptId: string;
  readonly admittedAtMs: number;
  readonly publishedAtMs: number;
  readonly durationMs: number;
  readonly late: boolean;
}

export interface PullRequestLatencySummary {
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly caseCount: number;
  readonly observedCases: number;
  readonly pending: number;
  readonly failed: number;
  readonly late: number;
  readonly missingAdmissionCount: number;
  readonly earliestVerifiedReview: PullRequestEarliestVerifiedReview | null;
}

export interface UnresolvedPullRequestMapping {
  readonly runId: string;
  readonly caseId: string;
  readonly headDigest: string;
}

export interface ReviewLatencyByPullRequestReport extends Omit<
  FirstReviewPresetEvidenceReport,
  'groups'
> {
  readonly groups: Array<
    FirstReviewPresetEvidenceReport['groups'][number] & {
      readonly pullRequestLatency: PullRequestLatencySummary[];
      readonly unresolvedMappingCount: number;
      readonly unresolvedMappings: UnresolvedPullRequestMapping[];
    }
  >;
}

type Binding = Pick<
  SyntheticReviewAdmission,
  'runId' | 'caseId' | 'corpusDigest' | 'configurationDigest' | 'headDigest'
>;

const caseIdentity = (runId: string, caseId: string) => JSON.stringify([runId, caseId]);
const bindingIdentity = (v: Binding) =>
  JSON.stringify([v.runId, v.caseId, v.corpusDigest, v.configurationDigest, v.headDigest]);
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
const pullRequestIdentity = (repository: string, pullRequestNumber: number) =>
  JSON.stringify([repository.toLowerCase(), pullRequestNumber]);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const compareEarliestReview = (
  a: PullRequestEarliestVerifiedReview,
  b: PullRequestEarliestVerifiedReview,
): number =>
  a.publishedAtMs - b.publishedAtMs ||
  a.admittedAtMs - b.admittedAtMs ||
  compareStrings(a.runId, b.runId) ||
  compareStrings(a.caseId, b.caseId) ||
  compareStrings(a.headDigest, b.headDigest) ||
  compareStrings(a.receiptId, b.receiptId);

interface MutablePullRequestBucket {
  repository: string;
  pullRequestNumber: number;
  caseCount: number;
  observedCases: number;
  pending: number;
  failed: number;
  late: number;
  missingAdmissionCount: number;
  earliestVerifiedReview: PullRequestEarliestVerifiedReview | null;
}

/**
 * Private offline helper that adds a PR-level latency breakdown alongside
 * `firstReviewPresetEvidence`. All receipts, admissions, publications, and
 * case-to-PR mappings are caller-trusted, tenant-isolated inputs; this helper
 * performs no I/O, does not authenticate evidence, and never pairs timestamps
 * from different heads or invents durations for missing observations.
 */
export function reviewLatencyByPullRequest(
  input: ReviewLatencyByPullRequestInput,
): ReviewLatencyByPullRequestReport {
  assertPlainDataObject(input, [
    'receipts',
    'admissions',
    'publications',
    'asOfMs',
    'deadlineMs',
    'mappings',
  ]);
  const raw = input as unknown as Record<string, unknown>;
  const mappingsInput = raw.mappings;
  if (!Array.isArray(mappingsInput)) {
    throw new Error('Invalid review latency by pull-request input');
  }
  assertDenseArray(mappingsInput);
  for (const mapping of mappingsInput) {
    evaluationDocumentDigest(mapping);
  }

  const baseInput: FirstReviewPresetEvidenceInput = {
    receipts: input.receipts,
    admissions: input.admissions,
    publications: input.publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
  };
  const baseReport = firstReviewPresetEvidence(baseInput);

  const runs = new Map<
    string,
    {
      receipt: EvaluationReceipt;
      configuration: GroupedReceiptInput['configuration'];
      groupKey: string;
    }
  >();
  const completedCases = new Set<string>();
  for (const item of input.receipts) {
    const { receipt, configuration } = item;
    if (runs.has(receipt.runId)) continue;
    const groupKey = groupIdentity(receipt.corpusDigest, configuration);
    runs.set(receipt.runId, { receipt, configuration, groupKey });
    if (receipt.outcome.status === 'completed') {
      for (const result of receipt.results) {
        completedCases.add(caseIdentity(receipt.runId, result.caseId));
      }
    }
  }

  const mappingsByCase = new Map<string, EvaluationCasePullRequestMapping>();
  const bucketsByGroup = new Map<string, Map<string, MutablePullRequestBucket>>();
  const ensureBucket = (
    groupKey: string,
    repository: string,
    pullRequestNumber: number,
  ): MutablePullRequestBucket => {
    let groupBuckets = bucketsByGroup.get(groupKey);
    if (!groupBuckets) {
      groupBuckets = new Map();
      bucketsByGroup.set(groupKey, groupBuckets);
    }
    const prKey = pullRequestIdentity(repository, pullRequestNumber);
    let bucket = groupBuckets.get(prKey);
    if (!bucket) {
      bucket = {
        repository,
        pullRequestNumber,
        caseCount: 0,
        observedCases: 0,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: null,
      };
      groupBuckets.set(prKey, bucket);
    }
    return bucket;
  };

  for (const rawMapping of mappingsInput) {
    assertPlainDataObject(rawMapping, [
      'evaluationRunId',
      'caseId',
      'repository',
      'pullRequestNumber',
      'preset',
    ]);
    const mapping = JSON.parse(JSON.stringify(rawMapping)) as EvaluationCasePullRequestMapping;
    const run = runs.get(mapping.evaluationRunId);
    const cKey = caseIdentity(mapping.evaluationRunId, mapping.caseId);
    if (
      !run ||
      run.receipt.outcome.status !== 'completed' ||
      !completedCases.has(cKey) ||
      mappingsByCase.has(cKey) ||
      typeof mapping.repository !== 'string' ||
      mapping.repository.length === 0 ||
      mapping.repository.trim() !== mapping.repository ||
      !Number.isSafeInteger(mapping.pullRequestNumber) ||
      mapping.pullRequestNumber < 1 ||
      mapping.preset !== run.configuration.preset
    ) {
      throw new Error('Invalid evaluation case pull-request mapping');
    }
    const normalizedMapping = { ...mapping, repository: mapping.repository.toLowerCase() };
    mappingsByCase.set(cKey, normalizedMapping);
    ensureBucket(run.groupKey, normalizedMapping.repository, normalizedMapping.pullRequestNumber);
  }

  const earliestPubByBinding = new Map<string, VerifiedReviewPublication>();
  for (const p of input.publications) {
    if (p.publishedAtMs > input.asOfMs) continue;
    const bKey = bindingIdentity(p);
    const prior = earliestPubByBinding.get(bKey);
    if (
      !prior ||
      p.publishedAtMs < prior.publishedAtMs ||
      (p.publishedAtMs === prior.publishedAtMs && compareStrings(p.receiptId, prior.receiptId) < 0)
    ) {
      earliestPubByBinding.set(bKey, p);
    }
  }

  const admittedCases = new Set<string>();
  const unresolvedByGroup = new Map<string, UnresolvedPullRequestMapping[]>();

  for (const admission of input.admissions) {
    const run = runs.get(admission.runId);
    if (!run) continue;
    const cKey = caseIdentity(admission.runId, admission.caseId);
    admittedCases.add(cKey);
    const mapping = mappingsByCase.get(cKey);
    if (!mapping) {
      const unresolved = unresolvedByGroup.get(run.groupKey) ?? [];
      unresolved.push({
        runId: admission.runId,
        caseId: admission.caseId,
        headDigest: admission.headDigest,
      });
      unresolvedByGroup.set(run.groupKey, unresolved);
      continue;
    }

    const bucket = ensureBucket(run.groupKey, mapping.repository, mapping.pullRequestNumber);
    bucket.caseCount++;
    const earliestPub = earliestPubByBinding.get(bindingIdentity(admission));
    if (earliestPub) {
      const durationMs = earliestPub.publishedAtMs - admission.admittedAtMs;
      const late = durationMs > input.deadlineMs;
      bucket.observedCases++;
      if (late) bucket.late++;
      const candidate: PullRequestEarliestVerifiedReview = {
        runId: admission.runId,
        caseId: admission.caseId,
        headDigest: admission.headDigest,
        receiptId: earliestPub.receiptId,
        admittedAtMs: admission.admittedAtMs,
        publishedAtMs: earliestPub.publishedAtMs,
        durationMs,
        late,
      };
      if (
        !bucket.earliestVerifiedReview ||
        compareEarliestReview(candidate, bucket.earliestVerifiedReview) < 0
      ) {
        bucket.earliestVerifiedReview = candidate;
      }
    } else {
      if (admission.failedAtMs !== null && admission.failedAtMs <= input.asOfMs) {
        bucket.failed++;
      } else {
        bucket.pending++;
      }
      if (input.asOfMs - admission.admittedAtMs > input.deadlineMs) {
        bucket.late++;
      }
    }
  }

  for (const [cKey, mapping] of mappingsByCase) {
    if (admittedCases.has(cKey)) continue;
    const run = runs.get(mapping.evaluationRunId);
    if (!run) continue;
    const bucket = ensureBucket(run.groupKey, mapping.repository, mapping.pullRequestNumber);
    bucket.missingAdmissionCount++;
  }

  return {
    ...baseReport,
    groups: baseReport.groups.map((group) => {
      const gKey = groupIdentity(group.corpusDigest, group.configuration);
      const groupBuckets = bucketsByGroup.get(gKey);
      const pullRequestLatency: PullRequestLatencySummary[] = groupBuckets
        ? [...groupBuckets.values()]
            .sort(
              (a, b) =>
                compareStrings(a.repository, b.repository) ||
                a.pullRequestNumber - b.pullRequestNumber,
            )
            .map((b) => ({
              repository: b.repository,
              pullRequestNumber: b.pullRequestNumber,
              caseCount: b.caseCount,
              observedCases: b.observedCases,
              pending: b.pending,
              failed: b.failed,
              late: b.late,
              missingAdmissionCount: b.missingAdmissionCount,
              earliestVerifiedReview: b.earliestVerifiedReview,
            }))
        : [];
      const unresolvedMappings = [...(unresolvedByGroup.get(gKey) ?? [])].sort(
        (a, b) =>
          compareStrings(a.runId, b.runId) ||
          compareStrings(a.caseId, b.caseId) ||
          compareStrings(a.headDigest, b.headDigest),
      );
      return {
        ...group,
        pullRequestLatency,
        unresolvedMappingCount: unresolvedMappings.length,
        unresolvedMappings,
      };
    }),
  };
}

function assertPlainDataObject(
  value: unknown,
  expectedKeys: readonly string[],
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || isProxy(value)) {
    throw new Error('Invalid review latency by pull-request input');
  }
  const keys = Object.keys(value);
  if (
    Object.getPrototypeOf(value) !== Object.prototype ||
    keys.length !== expectedKeys.length ||
    keys.some((key) => !expectedKeys.includes(key)) ||
    Object.getOwnPropertyNames(value).length !== keys.length ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid review latency by pull-request input');
  }
  for (const key of expectedKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error('Invalid review latency by pull-request input');
    }
  }
}

function assertDenseArray(value: unknown[]): void {
  if (
    isProxy(value) ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  ) {
    throw new Error('Invalid review latency by pull-request input');
  }
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      throw new Error('Invalid review latency by pull-request input');
    }
  }
}
