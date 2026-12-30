import {
  permissionSnapshotRepositories,
  type PermissionSnapshot,
  type PermissionSnapshotScope,
} from '@ctr/core';

type Actor = PermissionSnapshotScope & Readonly<{ actorId: string }>;
type Decision = Readonly<{
  decision: 'allow' | 'deny';
  agentId: string;
  runId: string;
  reviewedHead: string;
}>;
type AuditRecord = Readonly<{ outcome: 'allowed' | 'denied' | 'unavailable' }>;
type QueueRequest = Readonly<{
  requestId: string;
  actorId: string;
  tenantId: string;
  repositoryId: string;
  installationId: string;
  agentId: string;
  runId: string;
  reviewedHead: string;
}>;

export type AgentRerunRequest = Readonly<{
  nowMs: number;
  actor: Actor;
  permissionSnapshot: PermissionSnapshot | null | undefined;
  repositoryId: string;
  installationId: string;
  agentId: string;
  runId: string;
  reviewedHead: string;
  requestId: string;
  authorize: (
    request: Readonly<{
      actorId: string;
      tenantId: string;
      repositoryId: string;
      agentId: string;
      runId: string;
      reviewedHead: string;
    }>,
  ) => Promise<Decision | null>;
  audit: (record: AuditRecord) => Promise<void>;
  queue: Readonly<{ enqueue: (request: QueueRequest) => Promise<Readonly<{ accepted: boolean }>> }>;
}>;

export type AgentRerunResult = Readonly<{ status: 'queued' | 'denied' | 'unavailable' }>;

function validText(value: string, max: number): boolean {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

/** Offline request boundary; the caller supplies independently resolved current identity and snapshot. */
export async function requestAgentRerun(input: AgentRerunRequest): Promise<AgentRerunResult> {
  const actor = Object.freeze({ ...input.actor });
  const scope: PermissionSnapshotScope = Object.freeze({
    tenantId: actor.tenantId,
    sessionId: actor.sessionId,
    githubUserId: actor.githubUserId,
    appNamespace: actor.appNamespace,
    githubAppId: actor.githubAppId,
  });
  const request = Object.freeze({
    actorId: actor.actorId,
    tenantId: actor.tenantId,
    repositoryId: input.repositoryId,
    agentId: input.agentId,
    runId: input.runId,
    reviewedHead: input.reviewedHead,
  });
  const valid =
    validText(actor.actorId, 64) &&
    validText(input.repositoryId, 36) &&
    validText(input.installationId, 36) &&
    validText(input.agentId, 128) &&
    validText(input.runId, 128) &&
    validText(input.requestId, 200) &&
    /^[0-9a-f]{40}$/.test(input.reviewedHead);
  const repositories = permissionSnapshotRepositories(input.permissionSnapshot, scope, input.nowMs);
  const repositoryAllowed = repositories.some(
    (repository) =>
      repository.repositoryId === input.repositoryId &&
      repository.installationId === input.installationId,
  );

  let outcome: AuditRecord['outcome'] = 'denied';
  let allowed = false;
  if (valid && repositoryAllowed) {
    try {
      const decision = await input.authorize(request);
      allowed =
        decision?.decision === 'allow' &&
        decision.agentId === input.agentId &&
        decision.runId === input.runId &&
        decision.reviewedHead === input.reviewedHead;
      outcome = allowed ? 'allowed' : decision ? 'denied' : 'unavailable';
    } catch {
      outcome = 'unavailable';
    }
  }
  try {
    await input.audit(Object.freeze({ outcome }));
  } catch {
    return { status: 'unavailable' };
  }
  if (!allowed) return { status: outcome === 'unavailable' ? 'unavailable' : 'denied' };

  try {
    const result = await input.queue.enqueue(
      Object.freeze({
        requestId: input.requestId,
        actorId: actor.actorId,
        tenantId: actor.tenantId,
        repositoryId: input.repositoryId,
        installationId: input.installationId,
        agentId: input.agentId,
        runId: input.runId,
        reviewedHead: input.reviewedHead,
      }),
    );
    return result.accepted ? { status: 'queued' } : { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
}
