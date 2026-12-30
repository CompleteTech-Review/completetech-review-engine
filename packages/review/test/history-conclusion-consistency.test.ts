import { describe, expect, it } from 'vitest';
import { projectResultHistory } from '../src/result-history.js';

const oldHead = 'a'.repeat(40);
const currentHead = 'b'.repeat(40);

describe('history conclusion consistency', () => {
  it('captures the authoritative head once for both stale flags and conclusion', () => {
    let reads = 0;
    const input = {
      get headSha() {
        reads += 1;
        return reads === 1 ? currentHead : oldHead;
      },
      requiredAgents: ['security'],
      results: [
        {
          id: 'security',
          agentId: 'security',
          headSha: currentHead,
          outcome: 'non_blocking' as const,
        },
      ],
    };

    expect(projectResultHistory(input)).toEqual({
      history: [
        {
          id: 'security',
          agentId: 'security',
          headSha: currentHead,
          outcome: 'non_blocking',
          stale: false,
        },
      ],
      conclusion: 'non_blocking',
    });
    expect(reads).toBe(1);
  });

  it('captures changing result getters once and projects the validated outcome', () => {
    const reads = { headSha: 0, outcome: 0 };
    const row = {
      id: 'security',
      agentId: 'security',
      get headSha() {
        reads.headSha += 1;
        return currentHead;
      },
      get outcome() {
        reads.outcome += 1;
        return reads.outcome === 1 ? ('non_blocking' as const) : ('blocking' as const);
      },
    };

    expect(
      projectResultHistory({ headSha: currentHead, requiredAgents: ['security'], results: [row] }),
    ).toMatchObject({
      history: [{ headSha: currentHead, outcome: 'non_blocking', stale: false }],
      conclusion: 'non_blocking',
    });
    expect(reads).toEqual({ headSha: 1, outcome: 1 });
  });

  it('uses indexed traversal so custom iterators cannot hide required agents or a late blocker', () => {
    const requiredAgents = ['security', 'quality'];
    Object.defineProperty(requiredAgents, Symbol.iterator, {
      value: function* () {
        yield 'security';
      },
    });
    const results = [
      {
        id: 'security',
        agentId: 'security',
        headSha: currentHead,
        outcome: 'non_blocking' as const,
      },
      { id: 'quality', agentId: 'quality', headSha: currentHead, outcome: 'blocking' as const },
    ];
    Object.defineProperty(results, Symbol.iterator, {
      value: function* () {
        yield results[0]!;
      },
    });

    expect(projectResultHistory({ headSha: currentHead, requiredAgents, results })).toMatchObject({
      history: [{}, {}],
      conclusion: 'blocking',
    });
  });

  it('does not let a displayed stale success satisfy missing current work', () => {
    const result = {
      id: 'security',
      agentId: 'security',
      headSha: oldHead,
      outcome: 'non_blocking' as const,
    };
    expect(
      projectResultHistory({
        headSha: currentHead,
        requiredAgents: ['security'],
        results: [result],
      }),
    ).toEqual({
      history: [{ ...result, stale: true }],
      conclusion: 'incomplete',
    });
  });

  it('rejects duplicate current agents even when the rows are otherwise valid', () => {
    expect(() =>
      projectResultHistory({
        headSha: currentHead,
        requiredAgents: ['security'],
        results: [
          { id: 'one', agentId: 'security', headSha: currentHead, outcome: 'non_blocking' },
          { id: 'two', agentId: 'security', headSha: currentHead, outcome: 'blocking' },
        ],
      }),
    ).toThrow('Ambiguous current results');
  });

  it('retains ordinary large histories and accounts for a late blocker', () => {
    const results = Array.from({ length: 10_000 }, (_, index) => ({
      id: `stale-${index}`,
      agentId: `agent-${index}`,
      headSha: oldHead,
      outcome: 'non_blocking' as const,
    }));
    const lateBlocker = {
      id: 'late-blocker',
      agentId: 'late-agent',
      headSha: currentHead,
      outcome: 'blocking' as const,
    };

    expect(
      projectResultHistory({
        headSha: currentHead,
        requiredAgents: ['late-agent'],
        results: [...results, lateBlocker],
      }),
    ).toMatchObject({
      history: [...Array.from({ length: 10_000 }, () => ({ stale: true })), { stale: false }],
      conclusion: 'blocking',
    });
  });
});
