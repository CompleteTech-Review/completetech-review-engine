import { describe, expect, it } from 'vitest';
import { planMergeGroupReview, type MergeGroupReviewInput } from '../src/merge-group-plan.js';

const reviewed = 'a'.repeat(64);
const changed = 'b'.repeat(64);
const baseSha = 'c'.repeat(40);
const headSha = 'd'.repeat(40);

function digestSequence(values: string[]) {
  let reads = 0;
  return {
    get value() {
      const value = values[Math.min(reads, values.length - 1)];
      reads += 1;
      return value;
    },
    get reads() {
      return reads;
    },
  };
}

function input(overrides: Partial<MergeGroupReviewInput> = {}): MergeGroupReviewInput {
  return {
    baseSha,
    headSha,
    changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
    agents: [
      { id: 'old', paths: ['src/old.ts'] },
      { id: 'new', paths: ['src/new.ts'] },
      { id: 'both', paths: ['src/old.ts', 'src/new.ts'] },
      { id: 'other', paths: ['unrelated.ts'] },
    ],
    reviewedContextDigest: reviewed,
    groupContextDigest: reviewed,
    ...overrides,
  };
}

describe('merge group context capture', () => {
  it('uses the first differing digest observations even if later reads agree', () => {
    const reviewedDigest = digestSequence([reviewed, changed]);
    const groupDigest = digestSequence([changed, reviewed]);
    const value = input();
    Object.defineProperties(value, {
      reviewedContextDigest: { get: () => reviewedDigest.value },
      groupContextDigest: { get: () => groupDigest.value },
    });

    expect(planMergeGroupReview(value)).toEqual({ kind: 'full', headSha });
    expect(reviewedDigest.reads).toBe(1);
    expect(groupDigest.reads).toBe(1);
  });

  it('uses the first matching digest observations even if later reads differ', () => {
    const reviewedDigest = digestSequence([reviewed, changed]);
    const groupDigest = digestSequence([reviewed, changed]);
    const value = input({ changes: [{ path: 'unrelated.txt' }] });
    Object.defineProperties(value, {
      reviewedContextDigest: { get: () => reviewedDigest.value },
      groupContextDigest: { get: () => groupDigest.value },
    });

    expect(planMergeGroupReview(value)).toEqual({ kind: 'reuse', headSha });
    expect(reviewedDigest.reads).toBe(1);
    expect(groupDigest.reads).toBe(1);
  });

  it('rejects a malformed first digest observation without consulting a later valid value', () => {
    const reviewedDigest = digestSequence(['malformed', reviewed]);
    const groupDigest = digestSequence([reviewed, reviewed]);
    const value = input();
    Object.defineProperties(value, {
      reviewedContextDigest: { get: () => reviewedDigest.value },
      groupContextDigest: { get: () => groupDigest.value },
    });

    expect(() => planMergeGroupReview(value)).toThrow('Invalid merge group review input');
    expect(reviewedDigest.reads).toBe(1);
    expect(groupDigest.reads).toBe(1);
  });

  it('scopes every agent touching either endpoint of a rename when contexts match', () => {
    expect(planMergeGroupReview(input())).toEqual({
      kind: 'scoped',
      headSha,
      agents: ['both', 'new', 'old'],
    });
  });

  it('requires full review for differing contexts while still validating dependency scopes', () => {
    expect(() =>
      planMergeGroupReview(
        input({
          groupContextDigest: changed,
          agents: [{ id: 'invalid', paths: ['../escape'] }],
        }),
      ),
    ).toThrow('Invalid incremental review input');
  });
});
