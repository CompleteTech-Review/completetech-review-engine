import {
  assertMergeGroupSourcePreflight,
  createMergeGroupCheckReporter,
  MergeGroupPublicationUncertainError,
} from './merge-group-check.js';
import type { CheckRunRecord, CheckRunWriter, ComposedCheck } from './check-run.js';
import { planMergeGroupReview, type MergeGroupReviewInput } from './merge-group-plan.js';
import { z } from 'zod';

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const comparisonSchema = z.object({
  baseSha: sha,
  headSha: sha,
  prHeadSha: sha,
  prTreeSha: sha,
  mergeGroupTreeSha: sha,
  changes: z.array(z.object({ path: z.string(), previousPath: z.string().optional() })),
  agents: z.array(z.object({ id: z.string(), paths: z.array(z.string()) })),
  reviewedContextDigest: digest,
  groupContextDigest: digest,
});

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

export interface MergeGroupReuseCoordinator {
  (
    comparison: MergeGroupComparison,
    delivery: MergeGroupDelivery,
    source: CompletedMergeGroupSource,
    signal?: AbortSignal,
  ): Promise<MergeGroupReuseResult>;
  isFull(): boolean;
}

/** Coordinate offline planning and safe reuse publication. The reporter is retained for this coordinator's lifetime. */
export function createMergeGroupReuseCoordinator(writer: CheckRunWriter, dashboardOrigin: string) {
  const report = createMergeGroupCheckReporter(writer, dashboardOrigin);
  const coordinate: MergeGroupReuseCoordinator = async function coordinate(
    comparison: MergeGroupComparison,
    delivery: MergeGroupDelivery,
    source: CompletedMergeGroupSource,
    signal?: AbortSignal,
  ): Promise<MergeGroupReuseResult> {
    let plan: ReturnType<typeof planMergeGroupReview>;
    let checkedSource: ReturnType<typeof assertMergeGroupSourcePreflight>['source'];
    let checkedDelivery: ReturnType<typeof assertMergeGroupSourcePreflight>['delivery'];
    let checkedComparison: z.infer<typeof comparisonSchema>;
    try {
      const validated = assertMergeGroupSourcePreflight(delivery, source);
      checkedSource = validated.source;
      checkedDelivery = validated.delivery;
      checkedComparison = comparisonSchema.parse(comparison);
      if (
        checkedComparison.prHeadSha !== checkedSource.prHeadSha ||
        checkedComparison.baseSha !== checkedSource.reviewedInputs.baseSha ||
        checkedComparison.headSha !== checkedSource.mergeGroupHeadSha ||
        checkedDelivery.headSha !== checkedSource.mergeGroupHeadSha ||
        checkedComparison.prTreeSha !== checkedSource.prTreeSha ||
        checkedComparison.mergeGroupTreeSha !== checkedSource.mergeGroupTreeSha
      )
        return {
          kind: 'rejected',
          reason: 'comparison, delivery and source association do not match',
        };
      plan = planMergeGroupReview({
        ...checkedComparison,
        changes: checkedComparison.changes.map(({ path, previousPath }) =>
          previousPath === undefined ? { path } : { path, previousPath },
        ),
      });
    } catch {
      return { kind: 'rejected', reason: 'invalid comparison or association' };
    }
    if (plan.kind === 'scoped') {
      if (
        checkedSource.reviewedInputs.baseSha !== checkedSource.mergeGroupInputs.baseSha ||
        checkedSource.reviewedInputs.effectivePolicyDigest !==
          checkedSource.mergeGroupInputs.effectivePolicyDigest ||
        checkedSource.reviewedInputs.reviewInputsDigest !==
          checkedSource.mergeGroupInputs.reviewInputsDigest
      )
        return { kind: 'full', headSha: plan.headSha };
      return plan;
    }
    if (plan.kind !== 'reuse') return plan;
    if (
      checkedComparison.prTreeSha !== checkedComparison.mergeGroupTreeSha ||
      checkedSource.reviewedInputs.baseSha !== checkedSource.mergeGroupInputs.baseSha ||
      checkedSource.reviewedInputs.effectivePolicyDigest !==
        checkedSource.mergeGroupInputs.effectivePolicyDigest ||
      checkedSource.reviewedInputs.reviewInputsDigest !==
        checkedSource.mergeGroupInputs.reviewInputsDigest
    )
      return { kind: 'unresolved', headSha: plan.headSha, reason: 'tree-or-inputs-differ' };
    try {
      const check = await report(checkedDelivery, checkedSource, signal);
      return { kind: 'published', headSha: plan.headSha, check };
    } catch (error) {
      if (error instanceof MergeGroupPublicationUncertainError)
        return { kind: 'write_uncertain', headSha: plan.headSha };
      return { kind: 'rejected', reason: 'reporter rejected the publication preflight' };
    }
  };
  coordinate.isFull = report.isFull;
  return coordinate;
}
