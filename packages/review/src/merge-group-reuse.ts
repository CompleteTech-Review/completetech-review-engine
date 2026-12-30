import {
  assertMergeGroupSourcePreflight,
  createMergeGroupCheckReporter,
  MergeGroupPublicationUncertainError,
} from './merge-group-check.js';
import type { CheckRunRecord, CheckRunWriter, ComposedCheck } from './check-run.js';
import { planMergeGroupReview, type MergeGroupReviewInput } from './merge-group-plan.js';
import { z } from 'zod';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const comparisonHeadsSchema = z.object({ prHeadSha: sha, prTreeSha: sha, mergeGroupTreeSha: sha });

export interface MergeGroupComparison extends MergeGroupReviewInput {
  readonly prHeadSha: string;
  readonly prTreeSha: string;
  readonly mergeGroupTreeSha: string;
}

export interface MergeGroupDelivery {
  readonly action: 'checks_requested';
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

export interface CompletedMergeGroupSource {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly pullRequestNumber: number;
  readonly runId: string;
  readonly prHeadSha: string;
  readonly prTreeSha: string;
  readonly mergeGroupHeadSha: string;
  readonly mergeGroupTreeSha: string;
  readonly reviewedInputs: {
    readonly baseSha: string;
    readonly effectivePolicyDigest: string;
    readonly reviewInputsDigest: string;
  };
  readonly mergeGroupInputs: CompletedMergeGroupSource['reviewedInputs'];
  readonly check: ComposedCheck;
}

export type MergeGroupReuseResult =
  | { readonly kind: 'scoped'; readonly headSha: string; readonly agents: string[] }
  | { readonly kind: 'full'; readonly headSha: string }
  | {
      readonly kind: 'unresolved';
      readonly headSha: string;
      readonly reason: 'tree-or-inputs-differ';
    }
  | { readonly kind: 'published'; readonly headSha: string; readonly check: CheckRunRecord }
  | { readonly kind: 'rejected'; readonly reason: string }
  | { readonly kind: 'write_uncertain'; readonly headSha: string };

/** Coordinate offline planning and safe reuse publication. The reporter is retained for this coordinator's lifetime. */
export function createMergeGroupReuseCoordinator(writer: CheckRunWriter, dashboardOrigin: string) {
  const report = createMergeGroupCheckReporter(writer, dashboardOrigin);
  return async function coordinate(
    comparison: MergeGroupComparison,
    delivery: MergeGroupDelivery,
    source: CompletedMergeGroupSource,
    signal?: AbortSignal,
  ): Promise<MergeGroupReuseResult> {
    let plan: ReturnType<typeof planMergeGroupReview>;
    try {
      const { source: checkedSource, delivery: checkedDelivery } = assertMergeGroupSourcePreflight(
        delivery,
        source,
      );
      comparisonHeadsSchema.parse(comparison);
      if (
        comparison.prHeadSha !== checkedSource.prHeadSha ||
        comparison.baseSha !== checkedSource.reviewedInputs.baseSha ||
        comparison.headSha !== checkedSource.mergeGroupHeadSha ||
        checkedDelivery.headSha !== checkedSource.mergeGroupHeadSha ||
        comparison.prTreeSha !== checkedSource.prTreeSha ||
        comparison.mergeGroupTreeSha !== checkedSource.mergeGroupTreeSha
      )
        return {
          kind: 'rejected',
          reason: 'comparison, delivery and source association do not match',
        };
      plan = planMergeGroupReview(comparison);
    } catch {
      return { kind: 'rejected', reason: 'invalid comparison or association' };
    }
    if (plan.kind === 'scoped') {
      if (
        source.reviewedInputs.baseSha !== source.mergeGroupInputs.baseSha ||
        source.reviewedInputs.effectivePolicyDigest !==
          source.mergeGroupInputs.effectivePolicyDigest ||
        source.reviewedInputs.reviewInputsDigest !== source.mergeGroupInputs.reviewInputsDigest
      )
        return { kind: 'full', headSha: plan.headSha };
      return plan;
    }
    if (plan.kind !== 'reuse') return plan;
    if (
      comparison.prTreeSha !== comparison.mergeGroupTreeSha ||
      source.reviewedInputs.baseSha !== source.mergeGroupInputs.baseSha ||
      source.reviewedInputs.effectivePolicyDigest !==
        source.mergeGroupInputs.effectivePolicyDigest ||
      source.reviewedInputs.reviewInputsDigest !== source.mergeGroupInputs.reviewInputsDigest
    )
      return { kind: 'unresolved', headSha: plan.headSha, reason: 'tree-or-inputs-differ' };
    try {
      const check = await report(delivery, source, signal);
      return { kind: 'published', headSha: plan.headSha, check };
    } catch (error) {
      if (error instanceof MergeGroupPublicationUncertainError)
        return { kind: 'write_uncertain', headSha: plan.headSha };
      return { kind: 'rejected', reason: 'reporter rejected the publication preflight' };
    }
  };
}
