/** A snapshot supplied by a trusted future publisher, scoped to one pull request. */
export interface StaleReviewObservation {
  readonly id: number;
  readonly authorId: number;
  readonly commitId: string;
  readonly state: string;
}

export interface StaleReviewPlanInput {
  readonly headSha: string;
  readonly appBotId: number;
  readonly publishedReviewIds: readonly number[];
  readonly reviews: readonly StaleReviewObservation[];
}

const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const validSha = (sha: string) => typeof sha === 'string' && /^[a-f0-9]{40}$/i.test(sha);
const states = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING']);

/**
 * Select stale verdicts only. This pure function does not authenticate its inputs,
 * fetch a complete list, serialize publishers, or perform GitHub writes.
 */
export function planStaleReviewDismissals(input: StaleReviewPlanInput): number[] {
  const headSha = input.headSha;
  const appBotId = input.appBotId;
  if (
    !validSha(headSha) ||
    !validId(appBotId) ||
    !Array.isArray(input.publishedReviewIds) ||
    !Array.isArray(input.reviews)
  ) {
    throw new Error('Invalid stale review snapshot');
  }
  const published = new Set<number>();
  for (const id of input.publishedReviewIds) {
    if (!validId(id) || published.has(id)) throw new Error('Invalid publication receipts');
    published.add(id);
  }
  const seen = new Set<number>();
  const result: number[] = [];
  for (const review of input.reviews) {
    if (!review) throw new Error('Invalid review observation');
    let id: number;
    let authorId: number;
    let commitId: string;
    let state: string;
    try {
      id = review.id;
      authorId = review.authorId;
      commitId = review.commitId;
      state = review.state;
    } catch {
      throw new Error('Invalid review observation');
    }
    if (
      !validId(id) ||
      seen.has(id) ||
      !validId(authorId) ||
      !validSha(commitId) ||
      !states.has(state)
    ) {
      throw new Error('Invalid review observation');
    }
    seen.add(id);
    if (
      published.has(id) &&
      authorId === appBotId &&
      commitId.toLowerCase() !== headSha.toLowerCase() &&
      (state === 'APPROVED' || state === 'CHANGES_REQUESTED')
    ) {
      result.push(id);
    }
  }
  return result;
}
