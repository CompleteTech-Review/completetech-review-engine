import { describe, expect, it, vi } from 'vitest';
import { PermissionSnapshotSchema } from '@ctr/core';
import { requestAgentRerun } from '../src/agent-rerun-request.js';

const head = 'a'.repeat(40);
const base = {
  nowMs: 10_000,
  actor: {
    actorId: '42',
    tenantId: '11111111-1111-1111-1111-111111111111',
    sessionId: '22222222-2222-2222-2222-222222222222',
    githubUserId: '42',
    appNamespace: 'review' as const,
    githubAppId: '7',
  },
  repositoryId: '33333333-3333-3333-3333-333333333333',
  installationId: '44444444-4444-4444-4444-444444444444',
  agentId: 'security',
  runId: 'run-17',
  reviewedHead: head,
  requestId: 'request-abc',
};
const snapshot = (overrides: Record<string, unknown> = {}) =>
  PermissionSnapshotSchema.parse({
    state: 'ready',
    scope: {
      tenantId: base.actor.tenantId,
      sessionId: base.actor.sessionId,
      githubUserId: base.actor.githubUserId,
      appNamespace: base.actor.appNamespace,
      githubAppId: base.actor.githubAppId,
    },
    observedAtMs: 9_000,
    expiresAtMs: 11_000,
    repositories: [{ repositoryId: base.repositoryId, installationId: base.installationId }],
    ...overrides,
  });
function harness(overrides: Partial<Parameters<typeof requestAgentRerun>[0]> = {}) {
  const authorize = vi.fn(async () => ({
    decision: 'allow' as const,
    agentId: base.agentId,
    runId: base.runId,
    reviewedHead: head,
  }));
  const audit = vi.fn(async () => {});
  const enqueue = vi.fn(async () => ({ accepted: true as const }));
  const input = {
    ...base,
    permissionSnapshot: snapshot(),
    authorize,
    audit,
    queue: { enqueue },
    ...overrides,
  } as Parameters<typeof requestAgentRerun>[0];
  return { input, authorize, audit, enqueue };
}

describe('requestAgentRerun', () => {
  it('audits an allowed exact rerun before enqueueing with a stable identity', async () => {
    const h = harness();
    expect(await requestAgentRerun(h.input)).toEqual({ status: 'queued' });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'allowed' }));
    expect(h.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: base.requestId,
        agentId: base.agentId,
        runId: base.runId,
        reviewedHead: head,
      }),
    );
    expect(h.audit.mock.invocationCallOrder[0]).toBeLessThan(
      h.enqueue.mock.invocationCallOrder[0]!,
    );
  });

  it('denies expired access without authorization or enqueue', async () => {
    const h = harness({ nowMs: 11_000 });
    expect(await requestAgentRerun(h.input)).toEqual({ status: 'denied' });
    expect(h.authorize).not.toHaveBeenCalled();
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied' }));
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it.each([
    ['unrelated agent', { agentId: 'other', runId: base.runId, reviewedHead: head }],
    ['changed head', { agentId: base.agentId, runId: base.runId, reviewedHead: 'b'.repeat(40) }],
    ['different run', { agentId: base.agentId, runId: 'run-other', reviewedHead: head }],
    [
      'explicit denial',
      { decision: 'deny', agentId: base.agentId, runId: base.runId, reviewedHead: head },
    ],
  ])('audits and denies %s', async (_label, decision) => {
    const h = harness({ authorize: vi.fn(async () => decision as never) });
    expect(await requestAgentRerun(h.input)).toEqual({ status: 'denied' });
    expect(h.audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'denied' }));
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('does not enqueue if audit fails', async () => {
    const h = harness({
      audit: vi.fn(async () => {
        throw new Error('private audit detail');
      }),
    });
    expect(await requestAgentRerun(h.input)).toEqual({ status: 'unavailable' });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('reuses request identity when enqueue is retried', async () => {
    const h = harness();
    h.enqueue.mockRejectedValueOnce(new Error('provider detail'));
    expect(await requestAgentRerun(h.input)).toEqual({ status: 'unavailable' });
    expect(await requestAgentRerun(h.input)).toEqual({ status: 'queued' });
    expect(h.enqueue).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ requestId: base.requestId }),
    );
    expect(h.enqueue).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ requestId: base.requestId }),
    );
  });

  it('checks installation and repository as a bound pair', async () => {
    const h = harness({
      permissionSnapshot: snapshot({
        repositories: [
          {
            repositoryId: base.repositoryId,
            installationId: '55555555-5555-5555-5555-555555555555',
          },
        ],
      }),
    });
    expect(await requestAgentRerun(h.input)).toEqual({ status: 'denied' });
    expect(h.authorize).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });
});
