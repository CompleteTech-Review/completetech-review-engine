import { describe, expect, it } from 'vitest';
import { planIncrementalReview, type IncrementalReviewInput } from '../src/incremental-plan.js';
import {
  explainIncrementalReview,
  MAX_INCREMENTAL_ATTRIBUTION_MATCHES,
  type IncrementalAttributionOptions,
  type IncrementalPathMatch,
  type IncrementalReviewAttribution,
} from '@ctr/review';

const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);

function replaceIterator<T>(values: T[], iterator: () => Iterator<T>): T[] {
  Object.defineProperty(values, Symbol.iterator, { value: iterator });
  return values;
}

describe('incremental review path attribution', () => {
  it('exports the explanation API, limit, and public types from the package entry point', () => {
    const options: IncrementalAttributionOptions = { maxMatches: 1 };
    const match: IncrementalPathMatch = { path: 'src/app.ts', side: 'current' };
    const attribution: IncrementalReviewAttribution = explainIncrementalReview(
      {
        baseSha,
        headSha,
        changes: [{ path: match.path }],
        agents: [{ id: 'app', paths: [match.path] }],
        findings: [],
      },
      options,
    );

    expect(MAX_INCREMENTAL_ATTRIBUTION_MATCHES).toBe(10_000);
    expect(attribution.agents[0]?.matches).toEqual([match]);
  });

  it('explains overlapping agent scopes, rename sides, and open finding verifications in parity with the planner', () => {
    const input: IncrementalReviewInput = {
      baseSha,
      headSha,
      changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }, { path: 'docs/guide.md' }],
      agents: [
        { id: 'both-sides', paths: ['src/new.ts', 'src/old.ts', 'docs/other.md'] },
        { id: 'old-only', paths: ['src/old.ts'] },
        { id: 'new-only', paths: ['src/new.ts'] },
        { id: 'docs', paths: ['docs/guide.md'] },
        { id: 'unrelated', paths: ['src/untouched.ts'] },
      ],
      findings: [
        { id: 'f-open-2', status: 'open' },
        { id: 'f-closed', status: 'closed' },
        { id: 'f-open-1', status: 'open' },
      ],
    };

    const plan = planIncrementalReview(input);
    const attribution = explainIncrementalReview(input);

    expect(attribution.baseSha).toBe(plan.baseSha);
    expect(attribution.headSha).toBe(plan.headSha);
    expect(attribution.agents.map((entry) => entry.agentId)).toEqual(plan.agents);
    expect(attribution.verifications).toEqual(plan.verifications);

    expect(attribution).toEqual({
      baseSha,
      headSha,
      agents: [
        {
          agentId: 'both-sides',
          matches: [
            { path: 'src/new.ts', side: 'current', previousPath: 'src/old.ts' },
            { path: 'src/old.ts', side: 'old', currentPath: 'src/new.ts' },
          ],
        },
        {
          agentId: 'docs',
          matches: [{ path: 'docs/guide.md', side: 'current' }],
        },
        {
          agentId: 'new-only',
          matches: [{ path: 'src/new.ts', side: 'current', previousPath: 'src/old.ts' }],
        },
        {
          agentId: 'old-only',
          matches: [{ path: 'src/old.ts', side: 'old', currentPath: 'src/new.ts' }],
        },
      ],
      verifications: [
        { findingId: 'f-open-1', headSha },
        { findingId: 'f-open-2', headSha },
      ],
    });
  });

  it('keeps both current and old rename sides when a path is reused by another rename', () => {
    const input: IncrementalReviewInput = {
      baseSha,
      headSha,
      changes: [
        { path: 'b.ts', previousPath: 'a.ts' },
        { path: 'a.ts', previousPath: 'c.ts' },
      ],
      agents: [
        { id: 'watch-a', paths: ['a.ts'] },
        { id: 'watch-b', paths: ['b.ts'] },
        { id: 'watch-c', paths: ['c.ts'] },
      ],
      findings: [],
    };

    const plan = planIncrementalReview(input);
    const attribution = explainIncrementalReview(input);

    expect(attribution.agents.map((entry) => entry.agentId)).toEqual(plan.agents);
    expect(attribution.agents).toEqual([
      {
        agentId: 'watch-a',
        matches: [
          { path: 'a.ts', side: 'current', previousPath: 'c.ts' },
          { path: 'a.ts', side: 'old', currentPath: 'b.ts' },
        ],
      },
      {
        agentId: 'watch-b',
        matches: [{ path: 'b.ts', side: 'current', previousPath: 'a.ts' }],
      },
      {
        agentId: 'watch-c',
        matches: [{ path: 'c.ts', side: 'old', currentPath: 'a.ts' }],
      },
    ]);
  });

  it('treats paths as exact case-sensitive literals', () => {
    const input: IncrementalReviewInput = {
      baseSha,
      headSha,
      changes: [{ path: 'Src/Auth.ts' }],
      agents: [
        { id: 'exact', paths: ['Src/Auth.ts'] },
        { id: 'lower', paths: ['src/auth.ts'] },
      ],
      findings: [],
    };

    const plan = planIncrementalReview(input);
    const attribution = explainIncrementalReview(input);

    expect(attribution.agents.map((entry) => entry.agentId)).toEqual(plan.agents);
    expect(attribution.agents).toEqual([
      {
        agentId: 'exact',
        matches: [{ path: 'Src/Auth.ts', side: 'current' }],
      },
    ]);
  });

  it('attributes shared paths independently to every matching agent', () => {
    const input: IncrementalReviewInput = {
      baseSha,
      headSha,
      changes: [{ path: 'shared.ts' }],
      agents: [
        { id: 'second', paths: ['shared.ts'] },
        { id: 'first', paths: ['shared.ts'] },
      ],
      findings: [],
    };

    const plan = planIncrementalReview(input);
    const attribution = explainIncrementalReview(input);

    expect(attribution.agents.map((entry) => entry.agentId)).toEqual(plan.agents);
    expect(attribution.agents).toEqual([
      {
        agentId: 'first',
        matches: [{ path: 'shared.ts', side: 'current' }],
      },
      {
        agentId: 'second',
        matches: [{ path: 'shared.ts', side: 'current' }],
      },
    ]);
  });

  it('returns no selected agents on an empty diff while preserving open findings and excluding closed findings', () => {
    const input: IncrementalReviewInput = {
      baseSha,
      headSha,
      changes: [],
      agents: [{ id: 'reviewer', paths: ['src/app.ts'] }],
      findings: [
        { id: 'open-outside-scope', status: 'open' },
        { id: 'closed-finding', status: 'closed' },
      ],
    };

    const plan = planIncrementalReview(input);
    const attribution = explainIncrementalReview(input);

    expect(attribution).toEqual({
      baseSha,
      headSha,
      agents: [],
      verifications: [{ findingId: 'open-outside-scope', headSha }],
    });
    expect(attribution.agents).toEqual(plan.agents);
    expect(attribution.verifications).toEqual(plan.verifications);
  });

  it('rejects explanations that exceed the attribution match limit instead of truncating silently', () => {
    const changes = Array.from({ length: 50 }, (_, index) => ({
      path: `renamed-${String(index)}.ts`,
      previousPath: 'shared-old.ts',
    }));
    const agents = Array.from({ length: 201 }, (_, index) => ({
      id: `agent-${String(index).padStart(3, '0')}`,
      paths: ['shared-old.ts'],
    }));
    const input: IncrementalReviewInput = { baseSha, headSha, changes, agents, findings: [] };

    expect(MAX_INCREMENTAL_ATTRIBUTION_MATCHES).toBe(10_000);
    expect(planIncrementalReview(input).agents).toHaveLength(201);
    expect(() => explainIncrementalReview(input)).toThrow(/attribution match limit/i);
  });

  it('enforces a caller-supplied maxMatches bound without allowing it above the hard ceiling', () => {
    const input: IncrementalReviewInput = {
      baseSha,
      headSha,
      changes: [{ path: 'a.ts' }, { path: 'b.ts' }],
      agents: [
        { id: 'one', paths: ['a.ts', 'b.ts'] },
        { id: 'two', paths: ['a.ts'] },
      ],
      findings: [],
    };

    expect(explainIncrementalReview(input, { maxMatches: 3 }).agents).toHaveLength(2);
    expect(() => explainIncrementalReview(input, { maxMatches: 2 })).toThrow(
      /attribution match limit/i,
    );
    expect(() => explainIncrementalReview(input, { maxMatches: 0 })).toThrow();
    expect(() =>
      explainIncrementalReview(input, { maxMatches: MAX_INCREMENTAL_ATTRIBUTION_MATCHES + 1 }),
    ).toThrow();
  });

  it('reads each input property once and uses own numeric indices for consistency with the planner', () => {
    let headReads = 0;
    const changes = replaceIterator<{ path: string; previousPath?: string }>(
      [{ path: 'new.ts', previousPath: 'old.ts' }],
      function* () {
        yield { path: 'ignored.ts' };
      },
    );
    const input: IncrementalReviewInput = {
      baseSha,
      get headSha() {
        headReads += 1;
        return headReads === 1 ? headSha : 'c'.repeat(40);
      },
      changes,
      agents: [
        { id: 'old', paths: ['old.ts'] },
        { id: 'ignored', paths: ['ignored.ts'] },
      ],
      findings: [{ id: 'open-1', status: 'open' }],
    };

    const attribution = explainIncrementalReview(input);

    expect(headReads).toBe(1);
    expect(attribution).toEqual({
      baseSha,
      headSha,
      agents: [
        {
          agentId: 'old',
          matches: [{ path: 'old.ts', side: 'old', currentPath: 'new.ts' }],
        },
      ],
      verifications: [{ findingId: 'open-1', headSha }],
    });
  });

  it('reuses planner rejection of invalid, duplicate, and sparse inputs', () => {
    const valid: IncrementalReviewInput = {
      baseSha,
      headSha,
      changes: [{ path: 'a.ts' }],
      agents: [{ id: 'agent', paths: ['a.ts'] }],
      findings: [{ id: 'f1', status: 'open' }],
    };

    for (const invalid of [
      { ...valid, headSha: baseSha },
      { ...valid, baseSha: 'not-a-sha' },
      { ...valid, changes: [{ path: '../escape.ts' }] },
      { ...valid, changes: new Array<{ path: string }>(1) },
      { ...valid, agents: [{ id: 'agent', paths: ['a.ts', 'a.ts'] }] },
      { ...valid, agents: [{ id: 'agent', paths: new Array<string>(1) }] },
      {
        ...valid,
        findings: [
          { id: 'f1', status: 'open' },
          { id: 'f1', status: 'open' },
        ],
      },
      { ...valid, findings: new Array<{ id: string; status: 'open' }>(1) },
      { ...valid, findings: [{ id: 'f1', status: 'unknown' }] },
    ]) {
      expect(() => explainIncrementalReview(invalid as IncrementalReviewInput)).toThrow();
    }
  });
});
