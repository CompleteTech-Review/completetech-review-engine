import type { PlannerScopeReadInput } from '@ctr/db';
import type { PermissionSnapshot } from '@ctr/core';
import {
  downloadSealedScopeMarkdown,
  type ScopeReader,
  type VerifiedScopeApproval,
} from './sealed-scope-markdown.js';

/** The authenticated principal is the GitHub user bound to the session snapshot. */
export interface AuthorizedScopeDownloadRequest extends PlannerScopeReadInput {
  githubUserId: string;
}

export type CurrentPermissionSnapshotReader = (
  request: Readonly<AuthorizedScopeDownloadRequest>,
) => Promise<PermissionSnapshot | null>;

export type CurrentScopeApprovalReader = (
  request: Readonly<AuthorizedScopeDownloadRequest>,
) => Promise<VerifiedScopeApproval | null>;

export interface ScopeDownloadRevalidationReaders {
  permissionSnapshot: CurrentPermissionSnapshotReader;
  approval: CurrentScopeApprovalReader;
  retainedScope: ScopeReader;
}

function authorizedSnapshot(
  snapshot: PermissionSnapshot | null,
  request: Readonly<AuthorizedScopeDownloadRequest>,
): boolean {
  return (
    snapshot?.state === 'ready' &&
    snapshot.scope.tenantId === request.tenantId &&
    snapshot.scope.sessionId === request.sessionId &&
    snapshot.scope.githubUserId === request.githubUserId &&
    Date.now() >= snapshot.observedAtMs &&
    Date.now() < snapshot.expiresAtMs &&
    snapshot.repositories.some(({ repositoryId }) => repositoryId === request.repositoryId)
  );
}

function matchingApproval(
  approval: VerifiedScopeApproval | null,
  request: Readonly<AuthorizedScopeDownloadRequest>,
): approval is VerifiedScopeApproval {
  return Boolean(
    approval?.approved === true &&
    approval.tenantId === request.tenantId &&
    approval.repositoryId === request.repositoryId &&
    approval.sessionId === request.sessionId &&
    approval.version === request.version &&
    approval.draftId &&
    /^[a-f0-9]{64}$/.test(approval.contentHash),
  );
}

/** Read an approved exact draft only while its repository permission remains current. */
export async function downloadAuthorizedScopeMarkdown(
  readers: ScopeDownloadRevalidationReaders,
  request: AuthorizedScopeDownloadRequest,
): Promise<{ filename: string; content: string } | null> {
  const captured = Object.freeze({
    tenantId: request.tenantId,
    repositoryId: request.repositoryId,
    sessionId: request.sessionId,
    version: request.version,
    githubUserId: request.githubUserId,
  });
  if (
    !captured.tenantId ||
    !captured.repositoryId ||
    !captured.sessionId ||
    !captured.githubUserId ||
    !Number.isSafeInteger(captured.version) ||
    captured.version < 1
  )
    return null;

  const [initialSnapshot, initialApproval] = await Promise.all([
    readers.permissionSnapshot(captured),
    readers.approval(captured),
  ]);
  if (
    !authorizedSnapshot(initialSnapshot, captured) ||
    !matchingApproval(initialApproval, captured)
  )
    return null;
  const approvedDraftId = initialApproval.draftId;
  const approvedContentHash = initialApproval.contentHash;

  const rendered = await downloadSealedScopeMarkdown(
    readers.retainedScope,
    captured,
    initialApproval,
  );
  if (!rendered) return null;

  const [currentSnapshot, currentApproval] = await Promise.all([
    readers.permissionSnapshot(captured),
    readers.approval(captured),
  ]);
  if (
    !authorizedSnapshot(currentSnapshot, captured) ||
    !matchingApproval(currentApproval, captured) ||
    currentApproval.draftId !== approvedDraftId ||
    currentApproval.contentHash !== approvedContentHash
  )
    return null;
  return rendered;
}
