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
  const reviewedContextDigest = input?.reviewedContextDigest;
  const groupContextDigest = input?.groupContextDigest;
  const digest = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  if (!input || !digest(reviewedContextDigest) || !digest(groupContextDigest)) {
    throw new Error('Invalid merge group review input');
  }

  const baseSha = input.baseSha;
  const headSha = input.headSha;
  const changes = input.changes;
  const agents = input.agents;
  const plan = planIncrementalReview({ baseSha, headSha, changes, agents, findings: [] });
  if (reviewedContextDigest !== groupContextDigest) return { kind: 'full', headSha: plan.headSha };
  if (plan.agents.length) return { kind: 'scoped', headSha: plan.headSha, agents: plan.agents };
  return { kind: 'reuse', headSha: plan.headSha };
}
