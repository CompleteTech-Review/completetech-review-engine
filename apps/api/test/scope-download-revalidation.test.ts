import { describe, expect, it, vi } from 'vitest';
import { PermissionSnapshotSchema } from '@ctr/core';
import type { PlannerScopeReadInput, RetainedPlannerScope } from '@ctr/db';
import { downloadAuthorizedScopeMarkdown } from '../src/scope-download-revalidation.js';
import { downloadSealedScopeMarkdown } from '../src/sealed-scope-markdown.js';

const request = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  repositoryId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  version: 2,
  githubUserId: '42',
};
const readInput: PlannerScopeReadInput = {
  tenantId: request.tenantId,
  repositoryId: request.repositoryId,
  sessionId: request.sessionId,
  version: request.version,
};
const approval = {
  ...readInput,
  approved: true as const,
  draftId: 'draft',
  contentHash: 'a'.repeat(64),
};
const retained: RetainedPlannerScope = {
  draftId: approval.draftId,
  sessionId: request.sessionId,
  version: request.version,
  contentHash: approval.contentHash,
  scope: {
    interview_id: 'interview',
    summary: 'Approved summary',
    requirements: [{ key: 'R1', description: 'Ship', source: 'team', status: 'decided' }],
    recommendations: [],
    verifier_checks: [],
  },
};

function snapshot(repositoryId = request.repositoryId) {
  return PermissionSnapshotSchema.parse({
    state: 'ready',
    scope: {
      tenantId: request.tenantId,
      sessionId: request.sessionId,
      githubUserId: request.githubUserId,
      appNamespace: 'planner',
      githubAppId: '1',
    },
    observedAtMs: 0,
    expiresAtMs: Number.MAX_SAFE_INTEGER,
    repositories: [{ repositoryId, installationId: '00000000-0000-4000-8000-000000000004' }],
  });
}

function readers(overrides: Record<string, unknown> = {}) {
  return {
    permissionSnapshot: vi.fn().mockResolvedValue(snapshot()),
    approval: vi.fn().mockResolvedValue(approval),
    retainedScope: vi.fn().mockResolvedValue(retained),
    ...overrides,
  } as Parameters<typeof downloadAuthorizedScopeMarkdown>[0];
}

describe('authorized scope Markdown revalidation', () => {
  it('returns byte-identical output from the existing renderer after both checks pass', async () => {
    const dependencies = readers();
    const result = await downloadAuthorizedScopeMarkdown(dependencies, request);
    const expected = await downloadSealedScopeMarkdown(async () => retained, readInput, approval);
    expect(result).toEqual(expected);
    expect(dependencies.retainedScope).toHaveBeenCalledTimes(1);
    expect(dependencies.permissionSnapshot).toHaveBeenCalledTimes(2);
    expect(dependencies.approval).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['unavailable snapshot', null],
    [
      'wrong tenant',
      PermissionSnapshotSchema.parse({
        ...snapshot(),
        scope: { ...snapshot().scope, tenantId: '00000000-0000-4000-8000-000000000005' },
      }),
    ],
    [
      'wrong principal',
      PermissionSnapshotSchema.parse({
        ...snapshot(),
        scope: { ...snapshot().scope, githubUserId: '43' },
      }),
    ],
    [
      'wrong session',
      PermissionSnapshotSchema.parse({
        ...snapshot(),
        scope: { ...snapshot().scope, sessionId: '00000000-0000-4000-8000-000000000006' },
      }),
    ],
    ['wrong repository', snapshot('00000000-0000-4000-8000-000000000007')],
  ])('denies %s before reading retained content', async (_name, deniedSnapshot) => {
    const dependencies = readers({ permissionSnapshot: vi.fn().mockResolvedValue(deniedSnapshot) });
    expect(await downloadAuthorizedScopeMarkdown(dependencies, request)).toBeNull();
    expect(dependencies.retainedScope).not.toHaveBeenCalled();
  });

  it('denies a missing or mismatched approval before reading retained content', async () => {
    const dependencies = readers({
      approval: vi.fn().mockResolvedValue({
        ...approval,
        repositoryId: '00000000-0000-4000-8000-000000000008',
      }),
    });
    expect(await downloadAuthorizedScopeMarkdown(dependencies, request)).toBeNull();
    expect(dependencies.retainedScope).not.toHaveBeenCalled();
  });

  it('denies permission revocation while the retained read is pending', async () => {
    let readStarted!: () => void;
    let finishRead!: () => void;
    const started = new Promise<void>((resolve) => (readStarted = resolve));
    const pendingRead = new Promise<RetainedPlannerScope>(
      (resolve) => (finishRead = () => resolve(retained)),
    );
    const permissionSnapshot = vi
      .fn()
      .mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(null);
    const dependencies = readers({
      permissionSnapshot,
      retainedScope: vi.fn(async () => {
        readStarted();
        return pendingRead;
      }),
    });
    const pending = downloadAuthorizedScopeMarkdown(dependencies, request);
    await started;
    finishRead();
    expect(await pending).toBeNull();
  });

  it('denies changed approval during the retained read', async () => {
    const dependencies = readers({
      approval: vi
        .fn()
        .mockResolvedValueOnce(approval)
        .mockResolvedValueOnce({ ...approval, draftId: 'replacement' }),
    });
    expect(await downloadAuthorizedScopeMarkdown(dependencies, request)).toBeNull();
  });

  it('denies an approval whose content hash changes during the retained read', async () => {
    const dependencies = readers({
      approval: vi
        .fn()
        .mockResolvedValueOnce(approval)
        .mockResolvedValueOnce({ ...approval, contentHash: 'b'.repeat(64) }),
    });
    expect(await downloadAuthorizedScopeMarkdown(dependencies, request)).toBeNull();
  });

  it('reads and returns the explicitly requested historical approved version', async () => {
    const historicalRequest = { ...request, version: 1 };
    const historicalApproval = { ...approval, version: 1 };
    const historical = { ...retained, version: 1 };
    const dependencies = readers({
      approval: vi.fn().mockResolvedValue(historicalApproval),
      retainedScope: vi.fn().mockResolvedValue(historical),
    });
    const result = await downloadAuthorizedScopeMarkdown(dependencies, historicalRequest);
    expect(dependencies.retainedScope).toHaveBeenCalledWith({ ...readInput, version: 1 });
    expect(result?.filename).toBe('scope-v1.md');
  });

  it('captures the full request before awaiting readers', async () => {
    const mutableRequest = { ...request };
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    const permissionSnapshot = vi.fn(async () => {
      await wait;
      return snapshot();
    });
    const dependencies = readers({ permissionSnapshot });
    const pending = downloadAuthorizedScopeMarkdown(dependencies, mutableRequest);
    mutableRequest.repositoryId = '00000000-0000-4000-8000-000000000009';
    release();
    await pending;
    expect(permissionSnapshot).toHaveBeenCalledWith(request);
    expect(dependencies.retainedScope).toHaveBeenCalledWith(readInput);
  });
});
