import { createHash } from 'node:crypto';
import {
  digestRecommendationDraft,
  type RecommendationDraft,
  type RecommendationSelection,
} from './recommendation-decisions.js';
import {
  projectPartialWriteReceipt,
  type ReceiptBinding,
  type ReceiptEvidence,
} from './partial-write-receipt.js';
import type { DiffEntry } from './plan-object-diff.js';
import { buildRecommendationHierarchyBinding } from './recommendation-hierarchy-binding.js';
import type { TriagedPlanInput } from './triaged-plan.js';

export type RecommendationPlanBinding = Readonly<{
  recommendationVersion: string;
  recommendationDigest: string;
  selectionDigest: string;
  planVersion: number;
  planDigest: string;
}>;

/** Bind a checked-ID set independently from the underlying draft digest. */
export function digestRecommendationSelection(selection: RecommendationSelection): string {
  if (!selection || !Array.isArray(selection.checkedIds)) throw new Error('invalid selection');
  return createHash('sha256')
    .update(JSON.stringify(['recommendation-selection-v1', [...selection.checkedIds].sort()]))
    .digest('hex');
}

export type RecommendationIssueReadbackInput = Readonly<{
  draft: RecommendationDraft;
  selection: RecommendationSelection;
  hierarchy: Omit<TriagedPlanInput, 'requirements'>;
  binding: RecommendationPlanBinding;
  approvedObjects: readonly DiffEntry[];
  receiptBinding: ReceiptBinding;
  evidence: readonly ReceiptEvidence[];
}>;

export type ReconciledRecommendationTask = Readonly<{
  taskKey: string;
  issueKey: string;
  issueId: string;
  action: DiffEntry['action'];
}>;

/** Verify a selected recommendation's task issues against the exact approved roster and receipt. */
export function reconcileRecommendationIssueReadback(input: RecommendationIssueReadbackInput) {
  if (!input || !input.binding || !input.draft || !input.selection)
    throw new Error('invalid reconciliation input');
  const recommendationDigest = digestRecommendationDraft(input.draft);
  const selectionDigest = digestRecommendationSelection(input.selection);
  if (
    input.binding.recommendationVersion !== input.draft.version ||
    input.binding.recommendationVersion !== input.selection.version ||
    input.binding.recommendationDigest !== recommendationDigest ||
    input.binding.recommendationDigest !== input.selection.digest ||
    input.binding.selectionDigest !== selectionDigest
  )
    throw new Error('recommendation binding mismatch');
  if (
    !Number.isSafeInteger(input.binding.planVersion) ||
    input.binding.planVersion < 0 ||
    typeof input.binding.planDigest !== 'string' ||
    input.binding.planDigest.length === 0 ||
    input.binding.planDigest === input.binding.recommendationDigest ||
    input.receiptBinding.version !== input.binding.planVersion ||
    input.receiptBinding.digest !== input.binding.planDigest
  )
    throw new Error('plan receipt binding mismatch');

  const hierarchy = buildRecommendationHierarchyBinding({
    draft: input.draft,
    selection: input.selection,
    plan: input.hierarchy,
  });
  const sortedRoster = [...input.approvedObjects].sort((a, b) => a.key.localeCompare(b.key));
  const rosterByKey = new Map<string, DiffEntry>(sortedRoster.map((entry) => [entry.key, entry]));
  const taskIssueKeys = new Set(
    hierarchy.acceptedRecommendations.flatMap(({ tasks }) => tasks.map(({ issueKey }) => issueKey)),
  );
  for (const key of taskIssueKeys) {
    if (!rosterByKey.has(key)) throw new Error(`Missing approved task issue: ${key}`);
  }

  const rosterIndex = new Map(sortedRoster.map(({ key }, index) => [key, index]));
  const sortedEvidence = [...input.evidence].sort((a, b) => {
    const ai = rosterIndex.get(a.key);
    const bi = rosterIndex.get(b.key);
    if (ai === undefined || bi === undefined) return 0;
    return ai - bi;
  });
  const receipt = projectPartialWriteReceipt(input.receiptBinding, sortedRoster, sortedEvidence);
  const verifiedByKey = new Map<string, (typeof receipt.verified)[number]>(
    receipt.verified.map((item) => [item.key, item]),
  );
  const acceptedRecommendations = hierarchy.acceptedRecommendations.map((recommendation) => {
    const verifiedTasks: ReconciledRecommendationTask[] = [];
    const pendingTaskReadbacks: {
      recommendationId: string;
      requirementKey: string;
      taskKey: string;
      issueKey: string;
    }[] = [];
    for (const task of recommendation.tasks) {
      const verified = verifiedByKey.get(task.issueKey);
      if (verified) {
        verifiedTasks.push({
          taskKey: task.taskKey,
          issueKey: task.issueKey,
          issueId: verified.id,
          action: verified.action,
        });
      } else {
        pendingTaskReadbacks.push({
          recommendationId: recommendation.recommendationId,
          requirementKey: recommendation.requirementKey,
          taskKey: task.taskKey,
          issueKey: task.issueKey,
        });
      }
    }
    return {
      recommendationId: recommendation.recommendationId,
      requirementKey: recommendation.requirementKey,
      verifiedTasks,
      pendingTaskReadbacks,
    };
  });
  const pendingTaskReadbacks = acceptedRecommendations.flatMap(
    ({ pendingTaskReadbacks: pending }) => pending,
  );
  const untickedRecommendationIds = input.draft.recommendations
    .filter(({ id }) => !input.selection.checkedIds.includes(id))
    .map(({ id }) => id);
  return {
    recommendationDigest,
    planDigest: input.binding.planDigest,
    acceptedRecommendations,
    uncoveredRequirements: hierarchy.uncoveredDecisions,
    pendingTaskReadbacks,
    untickedRecommendationIds,
  };
}
