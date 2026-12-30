import { describe, expect, it } from 'vitest';
import { planIncrementalReview } from '../src/incremental-plan.js';
import { projectResultHistory, type HistoricalResult } from '../src/result-history.js';

const h1 = 'a'.repeat(40);
const h2 = 'b'.repeat(40);
const h3 = 'c'.repeat(40);
const base = '0'.repeat(40);

const agents = [
  { id: 'old-owner', paths: ['src/old.ts'] },
  { id: 'new-owner', paths: ['src/new.ts'] },
  { id: 'docs-owner', paths: ['docs/guide.md'] },
  { id: 'api-owner', paths: ['src/api.ts'] },
];

const findings = [
  { id: 'open-finding', status: 'open' as const },
  { id: 'closed-finding', status: 'closed' as const },
];

describe('incremental plan and result history replay', () => {
  it('replays three heads while retaining stale records and requiring current work', () => {
    const plans = [
      planIncrementalReview({
        baseSha: base,
        headSha: h1,
        changes: [{ path: 'src/new.ts', previousPath: 'src/old.ts' }],
        agents,
        findings,
      }),
      planIncrementalReview({
        baseSha: h1,
        headSha: h2,
        changes: [{ path: 'src/api.ts' }],
        agents,
        findings,
      }),
      planIncrementalReview({
        baseSha: h2,
        headSha: h3,
        changes: [{ path: 'docs/guide.md' }],
        agents,
        findings,
      }),
    ];

    expect(
      plans.map(({ agents: selected, verifications }) => ({ selected, verifications })),
    ).toEqual([
      {
        selected: ['new-owner', 'old-owner'],
        verifications: [{ findingId: 'open-finding', headSha: h1 }],
      },
      {
        selected: ['api-owner'],
        verifications: [{ findingId: 'open-finding', headSha: h2 }],
      },
      {
        selected: ['docs-owner'],
        verifications: [{ findingId: 'open-finding', headSha: h3 }],
      },
    ]);

    const results: HistoricalResult[] = [];
    results.push(
      { id: 'h1-old-blocker', agentId: 'old-owner', headSha: h1, outcome: 'blocking' },
      { id: 'h1-new-clean', agentId: 'new-owner', headSha: h1, outcome: 'non_blocking' },
      { id: 'h1-api-clean', agentId: 'api-owner', headSha: h1, outcome: 'non_blocking' },
      { id: 'h1-docs-clean', agentId: 'docs-owner', headSha: h1, outcome: 'non_blocking' },
    );
    const atH1 = projectResultHistory({
      headSha: h1,
      requiredAgents: ['old-owner', 'new-owner', 'api-owner', 'docs-owner'],
      results,
    });
    expect(atH1.conclusion).toBe('blocking');

    results.push(
      { id: 'h2-old-clean', agentId: 'old-owner', headSha: h2, outcome: 'non_blocking' },
      { id: 'h2-new-clean', agentId: 'new-owner', headSha: h2, outcome: 'non_blocking' },
      { id: 'h2-api-clean', agentId: 'api-owner', headSha: h2, outcome: 'non_blocking' },
      { id: 'h2-docs-clean', agentId: 'docs-owner', headSha: h2, outcome: 'non_blocking' },
    );
    const h1HistoryBeforeH2 = structuredClone(atH1.history);
    const atH2 = projectResultHistory({
      headSha: h2,
      requiredAgents: ['old-owner', 'new-owner', 'api-owner', 'docs-owner'],
      results,
    });
    expect(atH2.conclusion).toBe('non_blocking');
    expect(atH1.history).toEqual(h1HistoryBeforeH2);
    expect(atH2.history.slice(0, atH1.history.length)).toEqual(
      atH1.history.map((record) => ({ ...record, stale: true })),
    );

    results.push({
      id: 'h3-docs-clean',
      agentId: 'docs-owner',
      headSha: h3,
      outcome: 'non_blocking',
    });
    const beforeLateResult = projectResultHistory({
      headSha: h3,
      requiredAgents: ['old-owner', 'new-owner', 'api-owner', 'docs-owner'],
      results,
    });
    expect(beforeLateResult.conclusion).toBe('incomplete');

    const late = {
      id: 'late-h2-api',
      agentId: 'api-owner',
      headSha: h2,
      outcome: 'non_blocking' as const,
    };
    const h2HistoryBeforeLate = structuredClone(atH2.history);
    results.push(late);
    const afterLateResult = projectResultHistory({
      headSha: h3,
      requiredAgents: ['old-owner', 'new-owner', 'api-owner', 'docs-owner'],
      results,
    });
    expect(afterLateResult.conclusion).toBe('incomplete');
    expect(afterLateResult.history.at(-1)).toEqual({ ...late, stale: true });
    expect(afterLateResult.history).toContainEqual({
      id: 'h1-old-blocker',
      agentId: 'old-owner',
      headSha: h1,
      outcome: 'blocking',
      stale: true,
    });
    expect(atH2.history).toEqual(h2HistoryBeforeLate);
    expect(afterLateResult.history.slice(0, atH2.history.length)).toEqual(
      atH2.history.map((record) => ({ ...record, stale: true })),
    );
  });
});
