import { describe, expect, it } from 'vitest';
import { planMergeGroupReview } from '../src/merge-group-plan.js';

const input = {
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
  agents: [
    { id: 'one', paths: ['src/old.ts'] },
    { id: 'two', paths: ['src/new.ts'] },
    { id: 'other', paths: ['other.ts'] },
  ],
  reviewedContextDigest: 'c'.repeat(64),
  groupContextDigest: 'c'.repeat(64),
};

describe('merge group review plan', () => {
  it('scopes work to every agent depending on either side of a rename', () => {
    expect(planMergeGroupReview(input)).toEqual({
      kind: 'scoped',
      headSha: input.headSha,
      agents: ['one', 'two'],
    });
  });
  it('reuses the PR result when no review dependency changed', () => {
    expect(planMergeGroupReview({ ...input, changes: [{ path: 'unrelated.txt' }] })).toEqual({
      kind: 'reuse',
      headSha: input.headSha,
    });
  });
  it('requires a full review if other review context changes', () => {
    expect(planMergeGroupReview({ ...input, groupContextDigest: 'd'.repeat(64) })).toEqual({
      kind: 'full',
      headSha: input.headSha,
    });
  });
  it('rejects malformed or incomplete evidence, even if context differs', () => {
    for (const invalid of [
      { ...input, groupContextDigest: '' },
      { ...input, agents: undefined },
      { ...input, changes: [{ path: '../bad' }], groupContextDigest: 'd'.repeat(64) },
      { ...input, agents: [input.agents[0], input.agents[0]] },
    ])
      expect(() => planMergeGroupReview(invalid as typeof input)).toThrow();
  });
});
