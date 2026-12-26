import { describe, expect, it } from 'vitest';
import { planIncrementalReview } from '../src/incremental-plan.js';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const input = {
  baseSha: base,
  headSha: head,
  changes: [{ path: 'new.ts', previousPath: 'old.ts' }, { path: 'docs/a.md' }],
  agents: [
    { id: 'old', paths: ['old.ts'] },
    { id: 'new', paths: ['new.ts'] },
    { id: 'other', paths: ['other.ts'] },
  ],
  findings: [
    { id: 'f1', status: 'open' as const },
    { id: 'f2', status: 'closed' as const },
    { id: 'f3', status: 'open' as const },
  ],
};

describe('incremental review plan', () => {
  it('selects exact overlapping scopes including both rename paths and all open findings', () => {
    expect(planIncrementalReview(input)).toEqual({
      baseSha: base,
      headSha: head,
      agents: ['new', 'old'],
      verifications: [
        { findingId: 'f1', headSha: head },
        { findingId: 'f3', headSha: head },
      ],
    });
  });
  it('does not select unrelated agents or closed findings for an empty diff', () => {
    expect(planIncrementalReview({ ...input, changes: [] })).toEqual({
      baseSha: base,
      headSha: head,
      agents: [],
      verifications: [
        { findingId: 'f1', headSha: head },
        { findingId: 'f3', headSha: head },
      ],
    });
  });
  it('rejects sparse agent scopes, even after a matching path', () => {
    for (const paths of [new Array<string>(1), ['new.ts', ...new Array<string>(1)]]) {
      expect(() => planIncrementalReview({ ...input, agents: [{ id: 'agent', paths }] })).toThrow();
    }
    const paths = ['new.ts'];
    paths.length = 2;
    expect(() => planIncrementalReview({ ...input, agents: [{ id: 'agent', paths }] })).toThrow();
  });
  it('rejects duplicate paths within an agent scope', () => {
    expect(() =>
      planIncrementalReview({
        ...input,
        agents: [{ id: 'agent', paths: ['new.ts', 'new.ts'] }],
      }),
    ).toThrow();
  });
  it('allows different agents to share a scope path', () => {
    expect(
      planIncrementalReview({
        ...input,
        agents: [
          { id: 'first', paths: ['new.ts'] },
          { id: 'second', paths: ['new.ts'] },
        ],
      }).agents,
    ).toEqual(['first', 'second']);
  });
  it('rejects ambiguous or malformed input before returning a plan', () => {
    for (const invalid of [
      { ...input, headSha: base },
      { ...input, baseSha: 'bad' },
      { ...input, changes: [{ path: '../bad' }] },
      { ...input, agents: [input.agents[0]!, input.agents[0]!] },
      { ...input, findings: [input.findings[0]!, input.findings[0]!] },
      { ...input, findings: [{ id: 'x', status: 'unknown' }] },
    ])
      expect(() => planIncrementalReview(invalid as typeof input)).toThrow();
  });
});
