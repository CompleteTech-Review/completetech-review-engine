import { evaluationDocumentDigest } from '@ctr/db';
import { isProxy } from 'node:util/types';
import {
  baselineCostEvidenceReport,
  type BaselineCostEvidenceInput,
  type BaselineCostEvidenceReport,
} from './baseline-cost-evidence.js';
import {
  firstReviewPresetEvidence,
  type FirstReviewPresetEvidenceInput,
  type FirstReviewPresetEvidenceReport,
} from './first-review-preset-evidence.js';
import type { GroupedReceiptInput } from './grouped-receipt-report.js';

export interface CombinedPresetMetricsInput
  extends
    Omit<BaselineCostEvidenceInput, 'evaluations'>,
    Omit<FirstReviewPresetEvidenceInput, 'receipts'> {
  readonly evaluations: BaselineCostEvidenceInput['evaluations'];
}

export interface CombinedPresetMetricsReport {
  readonly version: 1;
  readonly groups: Array<
    BaselineCostEvidenceReport['groups'][number] & {
      missingAdmissionCount: FirstReviewPresetEvidenceReport['groups'][number]['missingAdmissionCount'];
      firstReview: FirstReviewPresetEvidenceReport['groups'][number]['firstReview'];
    }
  >;
}

const groupIdentity = (group: {
  corpusDigest: string;
  configuration: {
    agent: string;
    agentVersion: string;
    preset: string;
    presetVersion: string;
    model: string;
    modelVersion: string;
  };
}) =>
  JSON.stringify([
    group.corpusDigest,
    group.configuration.agent,
    group.configuration.agentVersion,
    group.configuration.preset,
    group.configuration.presetVersion,
    group.configuration.model,
    group.configuration.modelVersion,
  ]);

function snapshotEvaluations(value: unknown): GroupedReceiptInput[] {
  if (
    !Array.isArray(value) ||
    isProxy(value) ||
    value.length > 10000 ||
    Object.getOwnPropertyNames(value).length !== value.length + 1 ||
    Object.keys(value).length !== value.length ||
    Object.keys(value).some((key, index) => key !== String(index)) ||
    Reflect.ownKeys(value).some((key) => typeof key !== 'string')
  )
    throw new Error('Invalid combined preset metrics input');

  const snapshot: GroupedReceiptInput[] = [];
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor))
      throw new Error('Invalid combined preset metrics input');
    evaluationDocumentDigest(descriptor.value);
    snapshot.push(JSON.parse(JSON.stringify(descriptor.value)) as GroupedReceiptInput);
  }
  return snapshot;
}

/**
 * Combines offline quality, actual cost, and first-review observations for each
 * exact corpus and versioned agent/preset/model group. Inputs are caller-trusted
 * and tenant-isolated; this function performs no I/O or publication.
 */
export function combinedPresetMetricsReport(
  input: CombinedPresetMetricsInput,
): CombinedPresetMetricsReport {
  if (!input || typeof input !== 'object' || Array.isArray(input) || isProxy(input))
    throw new Error('Invalid combined preset metrics input');
  const evaluationsDescriptor = Object.getOwnPropertyDescriptor(input, 'evaluations');
  if (
    !evaluationsDescriptor ||
    !evaluationsDescriptor.enumerable ||
    !('value' in evaluationsDescriptor)
  )
    throw new Error('Invalid combined preset metrics input');

  const evaluations = snapshotEvaluations(evaluationsDescriptor.value);
  const cost = baselineCostEvidenceReport({
    evaluations,
    mappings: input.mappings,
    observations: input.observations,
  });
  const firstReview = firstReviewPresetEvidence({
    receipts: evaluations,
    admissions: input.admissions,
    publications: input.publications,
    asOfMs: input.asOfMs,
    deadlineMs: input.deadlineMs,
  });
  const costGroups = new Map(cost.groups.map((group) => [groupIdentity(group), group]));
  const reviewGroups = new Map(firstReview.groups.map((group) => [groupIdentity(group), group]));
  if (
    costGroups.size !== reviewGroups.size ||
    [...costGroups.keys()].some((key) => !reviewGroups.has(key))
  )
    throw new Error('Inconsistent preset group coverage');

  return {
    version: 1,
    groups: [...costGroups.entries()].map(([key, group]) => {
      const reviewGroup = reviewGroups.get(key);
      if (
        !reviewGroup ||
        JSON.stringify(group.configurationDigests) !==
          JSON.stringify(reviewGroup.configurationDigests)
      )
        throw new Error('Inconsistent configuration digest coverage');
      return {
        ...group,
        missingAdmissionCount: reviewGroup.missingAdmissionCount,
        firstReview: reviewGroup.firstReview,
      };
    }),
  };
}
