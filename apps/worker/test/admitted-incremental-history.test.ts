import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { projectResultHistory, type HistoricalResult } from '@ctr/review';
import {
  planAdmittedIncrementalComparison,
  type AdmittedIncrementalInventory,
  type AdmittedIncrementalPins,
} from '../src/admitted-incremental-comparison.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const repositoryId = '33333333-3333-3333-3333-333333333333';
const previous = 'a'.repeat(40);
const head = 'b'.repeat(40);
const divergent = 'c'.repeat(40);

const pins: AdmittedIncrementalPins = {
  tenantId,
  runId,
  repositoryId,
  pullNumber: 42,
  headSha: head,
};

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function admitted(options: { baseSha?: string; mergeBaseSha?: string } = {}): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: repositoryId,
    repositoryId,
    pullNumber: 42,
    headSha: head,
    app: 'review' as const,
    installationId: repositoryId,
    githubAppId: 2,
    githubInstallationId: 3,
    githubRepositoryId: 4,
    owner: 'acme',
    repo: 'repo',
  };
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 3,
    repositoryId: 4,
    owner: 'acme',
    repo: 'repo',
    pullNumber: 42,
    headSha: head,
    baseSha: options.baseSha ?? divergent,
    mergeBaseSha: options.mergeBaseSha ?? previous,
    files: [
      {
        filename: 'src/edited.ts',
        status: 'modified',
        sha: 'd'.repeat(40),
        additions: 4,
        deletions: 1,
        changes: 5,
        content: null,
      },
    ],
    diff: 'captured diff for src/edited.ts',
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: repositoryId,
      repositoryId,
      pullNumber: 42,
      headSha: head,
      app: 'review',
      installationId: repositoryId,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function reader(
  result: () => AdmittedCaptureRead | Promise<AdmittedCaptureRead> = () => admitted(),
) {
  return {
    read: vi.fn(async () => result()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

const inventory: AdmittedIncrementalInventory = {
  previousReviewedSha: previous,
  agents: [
    { id: 'edited-agent', paths: ['src/edited.ts'] },
    { id: 'prior-blocker', paths: ['src/edited.ts'] },
    { id: 'unchanged-agent', paths: ['src/unchanged.ts'] },
    { id: 'newly-required', paths: ['src/policy.ts'] },
  ],
  findings: [
    // Open finding lives outside src/edited.ts and must still be verified at the new head.
    { id: 'open-outside-edited-file', status: 'open' },
    { id: 'closed-outside-edited-file', status: 'closed' },
  ],
};

const requiredRoster = ['edited-agent', 'prior-blocker', 'unchanged-agent', 'newly-required'];

function priorHistory(): HistoricalResult[] {
  return [
    {
      id: 'prev-edited-clean',
      agentId: 'edited-agent',
      headSha: previous,
      outcome: 'non_blocking',
    },
    { id: 'prev-blocker', agentId: 'prior-blocker', headSha: previous, outcome: 'blocking' },
    {
      id: 'prev-unchanged-clean',
      agentId: 'unchanged-agent',
      headSha: previous,
      outcome: 'non_blocking',
    },
  ];
}

describe('admitted incremental comparison to head-bound history projection', () => {
  it('projects only planned completions against the trusted required roster', async () => {
    const comparison = await planAdmittedIncrementalComparison(
      reader(() => admitted({ baseSha: divergent, mergeBaseSha: previous })),
      pins,
      inventory,
    );
    expect(comparison.eligible).toBe(true);
    if (!comparison.eligible) return;

    expect(comparison.plan.baseSha).toBe(previous);
    expect(comparison.plan.headSha).toBe(head);
    expect(comparison.plan.agents).toEqual(['edited-agent', 'prior-blocker']);
    expect(comparison.plan.verifications).toEqual([
      { findingId: 'open-outside-edited-file', headSha: head },
    ]);

    const results = priorHistory();
    const initialResultsSnapshot = structuredClone(results);

    // Before any planned agent completes on the new head, stale rows stay visible
    // and cannot satisfy the trusted required roster.
    const beforePlanned = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: requiredRoster,
      results,
    });
    expect(beforePlanned.conclusion).toBe('incomplete');
    expect(beforePlanned.history.every((row) => row.stale)).toBe(true);
    expect(beforePlanned.history).toContainEqual({
      id: 'prev-blocker',
      agentId: 'prior-blocker',
      headSha: previous,
      outcome: 'blocking',
      stale: true,
    });

    // Simulate only the planned agents completing cleanly at the new head.
    const plannedCompletions: HistoricalResult[] = comparison.plan.agents.map((agentId) => ({
      id: `head-${agentId}-clean`,
      agentId,
      headSha: comparison.plan.headSha,
      outcome: 'non_blocking',
    }));

    // Completion 1: edited-agent finishes cleanly.
    results.push(plannedCompletions[0]!);
    const afterFirst = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: requiredRoster,
      results,
    });
    expect(afterFirst.conclusion).toBe('incomplete');
    expect(afterFirst.history.slice(0, 3).every((row) => row.stale)).toBe(true);
    expect(afterFirst.history.at(-1)).toEqual({
      ...plannedCompletions[0]!,
      stale: false,
    });

    // Completion 2: prior-blocker finishes cleanly. The newly required agent and
    // unscheduled unchanged agent still have no current result, so conclusion stays incomplete.
    results.push(plannedCompletions[1]!);
    const afterSecond = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: requiredRoster,
      results,
    });
    expect(afterSecond.conclusion).toBe('incomplete');
    expect(afterSecond.history.slice(0, 3)).toEqual(
      initialResultsSnapshot.map((row) => ({ ...row, stale: true })),
    );
    expect(afterSecond.history.slice(3)).toEqual(
      plannedCompletions.map((row) => ({ ...row, stale: false })),
    );

    // Even after the open finding verification is tracked at head, it does not synthesize
    // current agent results for unchanged-agent or newly-required.
    expect(comparison.plan.verifications).toEqual([
      { findingId: 'open-outside-edited-file', headSha: head },
    ]);

    // Against only the completed planned roster, the stale blocking row stays visible
    // and does not veto the clean current result.
    const plannedRosterProjection = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: comparison.plan.agents,
      results,
    });
    expect(plannedRosterProjection.conclusion).toBe('non_blocking');
    expect(plannedRosterProjection.history).toContainEqual({
      id: 'prev-blocker',
      agentId: 'prior-blocker',
      headSha: previous,
      outcome: 'blocking',
      stale: true,
    });

    // Earlier projections remain immutable after later results are appended.
    expect(beforePlanned.history).toEqual(
      initialResultsSnapshot.map((row) => ({ ...row, stale: true })),
    );
  });

  it('prevents a stale blocking row from vetoing a clean full roster and keeps a late stale row non-authoritative', async () => {
    const comparison = await planAdmittedIncrementalComparison(
      reader(() => admitted({ baseSha: divergent, mergeBaseSha: previous })),
      pins,
      inventory,
    );
    expect(comparison.eligible).toBe(true);
    if (!comparison.eligible) return;

    const results: HistoricalResult[] = [
      ...priorHistory(),
      ...requiredRoster.map((agentId) => ({
        id: `head-${agentId}-clean`,
        agentId,
        headSha: comparison.snapshot.headSha,
        outcome: 'non_blocking' as const,
      })),
    ];

    const clean = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: requiredRoster,
      results,
    });
    expect(clean.conclusion).toBe('non_blocking');
    expect(clean.history).toContainEqual({
      id: 'prev-blocker',
      agentId: 'prior-blocker',
      headSha: previous,
      outcome: 'blocking',
      stale: true,
    });

    // A late blocking result arriving for the previous SHA stays visible and stale.
    const lateBlocker: HistoricalResult = {
      id: 'late-prev-blocker',
      agentId: 'unchanged-agent',
      headSha: previous,
      outcome: 'blocking',
    };
    const afterLate = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: requiredRoster,
      results: [...results, lateBlocker],
    });
    expect(afterLate.conclusion).toBe('non_blocking');
    expect(afterLate.history.at(-1)).toEqual({ ...lateBlocker, stale: true });
  });

  it('keeps conclusion incomplete when a stale clean row exists for a missing required agent', async () => {
    const comparison = await planAdmittedIncrementalComparison(
      reader(() => admitted({ baseSha: divergent, mergeBaseSha: previous })),
      pins,
      inventory,
    );
    expect(comparison.eligible).toBe(true);
    if (!comparison.eligible) return;

    // Complete every required agent except unchanged-agent, which only has a stale clean row.
    const results: HistoricalResult[] = [
      ...priorHistory(),
      { id: 'head-edited', agentId: 'edited-agent', headSha: head, outcome: 'non_blocking' },
      { id: 'head-blocker', agentId: 'prior-blocker', headSha: head, outcome: 'non_blocking' },
      { id: 'head-new', agentId: 'newly-required', headSha: head, outcome: 'non_blocking' },
    ];

    const projected = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: requiredRoster,
      results,
    });
    expect(projected.conclusion).toBe('incomplete');
    expect(projected.history).toContainEqual({
      id: 'prev-unchanged-clean',
      agentId: 'unchanged-agent',
      headSha: previous,
      outcome: 'non_blocking',
      stale: true,
    });
  });

  it('marks comparison ineligible when the merge base differs from the previous reviewed SHA', async () => {
    const comparison = await planAdmittedIncrementalComparison(
      reader(() => admitted({ baseSha: previous, mergeBaseSha: divergent })),
      pins,
      inventory,
    );
    expect(comparison.eligible).toBe(false);
    expect(comparison.plan).toBeNull();
    expect(comparison.snapshot.headSha).toBe(head);

    // Without an eligible plan, prior rows remain visible and stale and yield incomplete.
    const projected = projectResultHistory({
      headSha: comparison.snapshot.headSha,
      requiredAgents: requiredRoster,
      results: priorHistory(),
    });
    expect(projected.conclusion).toBe('incomplete');
    expect(projected.history.every((row) => row.stale)).toBe(true);
  });

  it('does not plan when the admitted capture reader refuses access', async () => {
    await expect(
      planAdmittedIncrementalComparison(
        reader(() => {
          throw new Error('revoked');
        }),
        pins,
        inventory,
      ),
    ).rejects.toThrow('revoked');
  });
});
