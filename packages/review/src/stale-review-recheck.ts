import { planStaleReviewDismissals, type StaleReviewObservation } from './stale-review-plan.js';

/** A trusted PR scope that was authorized before the recheck begins. */
export interface AuthorizedStaleReviewBinding {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly pullRequestNumber: number;
  readonly appBotId: number;
  readonly expectedHeadSha: string;
}

/** A complete inventory read for the same authorized PR scope. */
export interface StaleReviewRecheckObservation {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly pullRequestNumber: number;
  readonly appBotId: number;
  readonly headSha: string;
  readonly complete: boolean;
  readonly reviews: readonly StaleReviewObservation[];
}

export type StaleReviewObservationReader = (
  binding: AuthorizedStaleReviewBinding,
) => Promise<StaleReviewRecheckObservation>;

export interface StaleReviewRecheckInput {
  readonly binding: AuthorizedStaleReviewBinding;
  /** IDs selected by the earlier plan. They are never expanded by this recheck. */
  readonly selectedReviewIds: readonly number[];
  readonly read: StaleReviewObservationReader;
}

export type StaleReviewRecheckResult =
  | { readonly status: 'ready'; readonly reviewIds: readonly number[] }
  | {
      readonly status: 'replan';
      readonly reason: 'head_changed' | 'uncertain_inventory';
      readonly reviewIds: readonly [];
    };

const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const validSha = (sha: string) => typeof sha === 'string' && /^[a-f0-9]{40}$/i.test(sha);
const replan = (reason: 'head_changed' | 'uncertain_inventory'): StaleReviewRecheckResult => ({
  status: 'replan',
  reason,
  reviewIds: [],
});

/**
 * Revalidates an earlier stale-verdict selection against one fresh complete read.
 * A ready result is a point-in-time candidate list, not authorization for a later
 * GitHub write; the head or review state can change after this function returns.
 */
export async function recheckStaleReviewDismissals(
  input: StaleReviewRecheckInput,
): Promise<StaleReviewRecheckResult> {
  const { binding, selectedReviewIds, read } = input;
  if (
    !binding ||
    !validId(binding.installationId) ||
    !validId(binding.repositoryId) ||
    !validId(binding.pullRequestNumber) ||
    !validId(binding.appBotId) ||
    !validSha(binding.expectedHeadSha) ||
    !Array.isArray(selectedReviewIds) ||
    typeof read !== 'function'
  ) {
    throw new Error('Invalid stale review recheck input');
  }
  const selected = new Set<number>();
  for (const id of selectedReviewIds) {
    if (!validId(id) || selected.has(id)) throw new Error('Invalid selected stale review IDs');
    selected.add(id);
  }

  let observed: StaleReviewRecheckObservation;
  try {
    observed = await read(binding);
  } catch {
    return replan('uncertain_inventory');
  }
  if (!observed || typeof observed !== 'object') return replan('uncertain_inventory');
  if (
    validSha(observed.headSha) &&
    observed.headSha.toLowerCase() !== binding.expectedHeadSha.toLowerCase()
  ) {
    return replan('head_changed');
  }
  if (
    observed.installationId !== binding.installationId ||
    observed.repositoryId !== binding.repositoryId ||
    observed.pullRequestNumber !== binding.pullRequestNumber ||
    observed.appBotId !== binding.appBotId ||
    observed.complete !== true ||
    !validSha(observed.headSha) ||
    !Array.isArray(observed.reviews)
  ) {
    return replan('uncertain_inventory');
  }

  try {
    const stillEligible = planStaleReviewDismissals({
      headSha: binding.expectedHeadSha,
      appBotId: binding.appBotId,
      publishedReviewIds: [...selected],
      reviews: observed.reviews,
    });
    return { status: 'ready', reviewIds: stillEligible.filter((id) => selected.has(id)) };
  } catch {
    return replan('uncertain_inventory');
  }
}
