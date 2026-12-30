import { describe, expect, it } from 'vitest';
import {
  recheckStaleReviewDismissals,
  type AuthorizedStaleReviewBinding,
  type StaleReviewRecheckObservation,
} from '../src/stale-review-recheck.js';

const head = 'a'.repeat(40);
const old = 'b'.repeat(40);
type MutableBinding = {
  -readonly [Key in keyof AuthorizedStaleReviewBinding]: AuthorizedStaleReviewBinding[Key];
};
const binding = () => ({
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  appBotId: 10,
  expectedHeadSha: head,
});
const review = (id: number, authorId = 10) => ({
  id,
  authorId,
  commitId: old,
  state: 'APPROVED',
});
const observation = (overrides: Partial<StaleReviewRecheckObservation> = {}) => ({
  installationId: 1,
  repositoryId: 2,
  pullRequestNumber: 3,
  appBotId: 10,
  headSha: head,
  complete: true,
  reviews: [review(1), review(2)],
  ...overrides,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('stale review selection binding snapshot', () => {
  it('uses the original binding when the caller mutates it during the deferred read', async () => {
    const authorized = binding();
    const pending = deferred<StaleReviewRecheckObservation>();
    let readerBinding: AuthorizedStaleReviewBinding | undefined;
    const result = recheckStaleReviewDismissals({
      binding: authorized,
      selectedReviewIds: [1],
      read: (received) => {
        readerBinding = received;
        return pending.promise;
      },
    });

    authorized.installationId = 90;
    authorized.repositoryId = 91;
    authorized.pullRequestNumber = 92;
    authorized.appBotId = 93;
    authorized.expectedHeadSha = 'c'.repeat(40);
    pending.resolve(observation());

    await expect(result).resolves.toEqual({ status: 'ready', reviewIds: [1] });
    expect(readerBinding).toEqual(binding());
    expect(readerBinding).not.toBe(authorized);
  });

  it('does not let the reader mutate the scope used for validation or planning', async () => {
    const authorized = binding();
    await expect(
      recheckStaleReviewDismissals({
        binding: authorized,
        selectedReviewIds: [1],
        read: async (received) => {
          const mutableReceived = received as MutableBinding;
          mutableReceived.installationId = 90;
          mutableReceived.repositoryId = 91;
          mutableReceived.pullRequestNumber = 92;
          mutableReceived.appBotId = 93;
          mutableReceived.expectedHeadSha = 'c'.repeat(40);
          return observation();
        },
      }),
    ).resolves.toEqual({ status: 'ready', reviewIds: [1] });
    expect(authorized).toEqual(binding());
  });

  it('keeps the original selected IDs when the caller changes the array during the read', async () => {
    const selected = [1];
    const pending = deferred<StaleReviewRecheckObservation>();
    const result = recheckStaleReviewDismissals({
      binding: binding(),
      selectedReviewIds: selected,
      read: () => pending.promise,
    });

    selected.splice(0, 1, 2);
    pending.resolve(observation());

    await expect(result).resolves.toEqual({ status: 'ready', reviewIds: [1] });
  });

  it('returns the stable selected verdicts for an unchanged complete read', async () => {
    await expect(
      recheckStaleReviewDismissals({
        binding: binding(),
        selectedReviewIds: [1],
        read: async () => observation(),
      }),
    ).resolves.toEqual({ status: 'ready', reviewIds: [1] });
  });

  it('requires replanning when the reader observes a different head', async () => {
    await expect(
      recheckStaleReviewDismissals({
        binding: binding(),
        selectedReviewIds: [1],
        read: async () => observation({ headSha: 'c'.repeat(40) }),
      }),
    ).resolves.toEqual({ status: 'replan', reason: 'head_changed', reviewIds: [] });
  });

  it('never makes IDs eligible for a substituted repository or app bot', async () => {
    for (const overrides of [{ repositoryId: 99 }, { appBotId: 99 }]) {
      await expect(
        recheckStaleReviewDismissals({
          binding: binding(),
          selectedReviewIds: [1],
          read: async () => observation(overrides),
        }),
      ).resolves.toEqual({ status: 'replan', reason: 'uncertain_inventory', reviewIds: [] });
    }
  });
});
