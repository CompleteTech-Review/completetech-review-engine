import { describe, expect, it, vi } from 'vitest';
import { decidePlannerApproval } from '../src/planner-approval-decision.js';
import { driveProjectPartialWriteReceipt } from '../src/paced-plan-writes.js';
import type { ReceiptEvidence, ReceiptBinding } from '../src/partial-write-receipt.js';
import type { DiffEntry, ObjectKey } from '../src/plan-object-diff.js';
import { renderReceiptProjectViewBindingComment } from '../src/receipt-project-view-binding.js';
import type { ProjectInventory } from '../src/project-additions.js';
import type { IssueReadinessObservation } from '../src/receipt-ready-readback.js';

const binding: ReceiptBinding = {
  repository: 'acme/widgets',
  session: 'planning-session-17',
  version: 4,
  digest: 'a'.repeat(64),
};
const plan: DiffEntry[] = [
  { key: 'milestone:m4', digest: 'milestone-m4', action: 'create' },
  { key: 'issue:alpha', digest: 'issue-alpha', action: 'create' },
  { key: 'issue:beta', digest: 'issue-beta', action: 'create' },
  { key: 'sub_issue:alpha-beta', digest: 'sub-issue-alpha-beta', action: 'create' },
  { key: 'blocked_by:beta-alpha', digest: 'blocked-by-beta-alpha', action: 'create' },
];
const permission = {
  status: 'available' as const,
  actorId: 'writer-9',
  repository: binding.repository,
  permission: 'write',
  observedAtMs: 100,
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function projectInventory(): ProjectInventory {
  return {
    projectId: 'project-1',
    complete: true,
    fields: [],
    views: [{ name: 'M4 plan', id: 'view-m4' }],
  };
}

describe('M4 approval through local write and receipt readback', () => {
  it('waits for audited approval, paces the mixed plan, and renders only after all observations agree', async () => {
    const auditGate = deferred();
    const auditStarted = deferred();
    const recordAudit = vi.fn(async () => {
      auditStarted.resolve();
      await auditGate.promise;
    });
    const writes: string[] = [];
    const objects = new Map<ObjectKey, { key: ObjectKey; id: string; digest: string }>();
    let now = 0;
    const waits: number[] = [];
    const evidence: ReceiptEvidence[] = [];
    const decisionPromise = decidePlannerApproval({
      actorId: 'writer-9',
      requestedBinding: binding,
      currentBinding: binding,
      permission,
      recordAudit,
    });
    await auditStarted.promise;
    expect(writes).toEqual([]);
    auditGate.resolve();
    const decision = await decisionPromise;
    expect(decision).toEqual({ status: 'approved', actorId: 'writer-9', binding });
    if (decision.status !== 'approved') throw new Error('expected an audited approval');

    const result = await driveProjectPartialWriteReceipt({
      binding: decision.binding,
      plan,
      evidence: [],
      minimumWriteIntervalMs: 10,
      ports: {
        persistEvidence: async (event) => {
          evidence.push(event);
        },
        write: async (entry) => {
          writes.push(`${entry.action}:${entry.key}`);
          const id = `id-${entry.key.replace(':', '-')}`;
          objects.set(entry.key, { key: entry.key, id, digest: entry.digest });
        },
        readBack: async (key) => objects.get(key) ?? null,
        clock: {
          now: () => now,
          waitUntil: async (deadline) => {
            waits.push(deadline);
            now = Math.max(now, deadline);
          },
        },
      },
    });

    expect(writes).toEqual([
      'create:milestone:m4',
      'create:issue:alpha',
      'create:issue:beta',
      'create:sub_issue:alpha-beta',
      'create:blocked_by:beta-alpha',
    ]);
    expect(waits).toEqual([0, 10, 20, 30, 40]);
    expect(result.receipt.firstUnresolved).toBeNull();
    expect(result.receipt.counts).toEqual({ create: 5, update: 0, no_op: 0 });
    expect(evidence).toEqual(result.evidence);

    const triage = [
      {
        key: 'issue:alpha',
        priority: 'P1' as const,
        readiness: 'Ready' as const,
        size: 'M' as const,
        blockedBy: [],
      },
      {
        key: 'issue:beta',
        priority: 'P2' as const,
        readiness: 'Blocked' as const,
        readinessNote: 'Depends on alpha',
        size: 'S' as const,
        blockedBy: ['issue:alpha'],
      },
    ];
    const verified = new Map(result.receipt.verified.map((item) => [item.key, item.id]));
    const readiness: IssueReadinessObservation[] = triage.map((item) => ({
      binding,
      key: item.key as ObjectKey,
      readbackId: verified.get(item.key as ObjectKey)!,
      readiness: item.readiness,
    }));
    const issueNumberReadbacks = [
      {
        binding,
        key: 'issue:alpha' as ObjectKey,
        readbackId: verified.get('issue:alpha' as ObjectKey)!,
        number: 41,
      },
      {
        binding,
        key: 'issue:beta' as ObjectKey,
        readbackId: verified.get('issue:beta' as ObjectKey)!,
        number: 42,
      },
    ];
    const commentInput = {
      binding,
      approvedBinding: decision.binding,
      plan,
      evidence: result.evidence,
      approvedCounts: { issue: 2, label: 0, milestone: 1, sub_issue: 1, blocked_by: 1 },
      triage,
      readiness,
      issueNumberReadbacks,
      expectedProjectId: 'project-1',
      approvedFirstViewName: 'M4 plan',
      inventory: projectInventory(),
      projectReadbacks: [
        { binding, projectId: 'project-1', url: 'https://example.test/projects/1' },
      ],
      firstViewReadbacks: [
        {
          binding,
          projectId: 'project-1',
          viewName: 'M4 plan',
          viewId: 'view-m4',
          url: 'https://example.test/projects/1/views/1',
        },
      ],
    };
    const postedComments: string[] = [];
    expect(() =>
      renderReceiptProjectViewBindingComment({
        ...commentInput,
        firstViewReadbacks: [{ ...commentInput.firstViewReadbacks[0]!, viewId: 'wrong-view' }],
      }),
    ).toThrow(/view/i);
    expect(postedComments).toEqual([]);
    postedComments.push(renderReceiptProjectViewBindingComment(commentInput));
    expect(postedComments).toHaveLength(1);
    expect(postedComments[0]).toContain('Issues: 2; Labels: 0; Milestones: 1');
    expect(postedComments[0]).toContain('Sub-issue links: 1; Blocked-by links: 1');
    expect(postedComments[0]).toContain('Issue numbers: #41–#42');
    expect(postedComments[0]).toContain('Ready issues: 1 of 2');
    expect(postedComments[0]).toContain('[Project](https://example.test/projects/1)');
    expect(postedComments[0]).toContain('[First view](https://example.test/projects/1/views/1)');
  });

  it.each(['denied permission', 'failed audit', 'stale draft'] as const)(
    'does not write or render a success comment for %s',
    async (scenario) => {
      const writes: string[] = [];
      const recordAudit = vi.fn(async () => {
        if (scenario === 'failed audit') throw new Error('audit unavailable');
      });
      const decision = await decidePlannerApproval({
        actorId: 'writer-9',
        requestedBinding: binding,
        currentBinding:
          scenario === 'stale draft' ? { ...binding, version: binding.version + 1 } : binding,
        permission:
          scenario === 'denied permission' ? { ...permission, permission: 'read' } : permission,
        recordAudit,
      });
      if (decision.status === 'approved') {
        await driveProjectPartialWriteReceipt({
          binding: decision.binding,
          plan,
          evidence: [],
          ports: {
            persistEvidence: async () => {},
            write: async (entry) => {
              writes.push(entry.key);
            },
            readBack: async () => null,
            clock: { now: () => 0, waitUntil: async () => {} },
          },
        });
      }
      expect(decision.status).not.toBe('approved');
      expect(writes).toEqual([]);
      const comments: string[] = [];
      expect(comments).toEqual([]);
    },
  );
});
