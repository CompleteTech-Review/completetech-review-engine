import { planIncrementalReview, type IncrementalReviewInput } from './incremental-plan.js';

/** Trusted complete dependency scopes and diff, plus independently established context digests. */
export interface MergeGroupReviewInput extends Omit<IncrementalReviewInput, 'findings'> {
  readonly reviewedContextDigest: string;
  readonly groupContextDigest: string;
}

/** Plans work only. It neither authenticates evidence nor executes or publishes a review. */
export function planMergeGroupReview(
  input: MergeGroupReviewInput,
):
  | { kind: 'reuse'; headSha: string }
  | { kind: 'scoped'; headSha: string; agents: string[] }
  | { kind: 'full'; headSha: string } {
  const digest = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  if (!input || !digest(input.reviewedContextDigest) || !digest(input.groupContextDigest)) {
    throw new Error('Invalid merge group review input');
  }
  const plan = planIncrementalReview({ ...input, findings: [] });
  if (input.reviewedContextDigest !== input.groupContextDigest)
    return { kind: 'full', headSha: plan.headSha };
  if (plan.agents.length) return { kind: 'scoped', headSha: plan.headSha, agents: plan.agents };
  return { kind: 'reuse', headSha: plan.headSha };
}
