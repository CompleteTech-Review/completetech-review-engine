import { randomUUID } from 'node:crypto';
import Fastify, { type LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { PermissionSnapshotScope } from '@ctr/core';
import type { PlannerScopeReadInput, RetainedPlannerScope } from '@ctr/db';
import { registerAuthorization, type VerifiedPrincipal } from '../src/authorization.js';
import {
  registerPlanningScopeRoute,
  type PlanningScopePorts,
} from '../src/planning-scope-route.js';
import {
  downloadSealedScopeMarkdown,
  type VerifiedScopeApproval,
} from '../src/sealed-scope-markdown.js';

const scope = {
  tenantId: randomUUID(),
  sessionId: randomUUID(),
  githubUserId: '123',
  appNamespace: 'planner',
  githubAppId: '456',
} satisfies PermissionSnapshotScope;
const principal: VerifiedPrincipal = {
  tenantId: scope.tenantId,
  actor: { type: 'user', id: 'github:123' },
  actions: ['session'],
};
const repository = { repositoryId: randomUUID(), installationId: randomUUID() };
const input = {
  tenantId: scope.tenantId,
  repositoryId: repository.repositoryId,
  sessionId: randomUUID(),
  version: 1,
};
const path = `/tenants/${input.tenantId}/repositories/${input.repositoryId}/planning-sessions/${input.sessionId}/scope`;

function draft(version: number, summary: string): RetainedPlannerScope {
  return {
    sessionId: input.sessionId,
    version,
    draftId: randomUUID(),
    contentHash: (version === 1 ? 'a' : 'b').repeat(64),
    scope: {
      interview_id: randomUUID(),
      summary,
      requirements: [{ key: 'R1', description: 'Résumé', source: 'answer', status: 'decided' }],
      recommendations: [],
      verifier_checks: [],
    },
  };
}

const older = draft(1, 'Earlier draft <script> [link](target)');
const newer = draft(2, 'Later draft');
const approved: VerifiedScopeApproval = {
  ...input,
  approved: true,
  draftId: older.draftId,
  contentHash: older.contentHash,
};

function setup(withHook = true) {
  const app = Fastify();
  onTestFinished(() => app.close());
  const audit = { writeTenant: vi.fn(), writeSecurity: vi.fn() };
  const resolve = vi.fn(async (): Promise<VerifiedPrincipal | null> => principal);
  if (withHook) registerAuthorization(app, { audit, resolve });

  const observedAtMs = Date.now();
  const snapshot = {
    state: 'ready',
    scope,
    observedAtMs,
    expiresAtMs: observedAtMs + 60_000,
    repositories: [repository],
  };
  const access = { scope, installationId: repository.installationId, snapshot };
  const currentAccess = vi.fn<PlanningScopePorts['currentAccess']>().mockResolvedValue(access);
  const verifyApproval = vi.fn<PlanningScopePorts['verifyApproval']>(async (target) =>
    target.version === 1 ? { ...approved } : null,
  );
  const readScope = vi.fn(
    async (target: PlannerScopeReadInput): Promise<RetainedPlannerScope | null> =>
      [older, newer].find((item) => item.version === target.version) ?? null,
  );
  registerPlanningScopeRoute(app, { currentAccess, verifyApproval, readScope });
  const get = (url = path + '?version=1') =>
    app.inject({ method: 'GET', url, headers: { 'x-approved': 'true', 'x-actor': 'github:123' } });
  return { get, audit, resolve, snapshot, access, currentAccess, verifyApproval, readScope };
}

afterEach(() => {
  vi.restoreAllMocks();
});

function denied(response: LightMyRequestResponse, status = 403) {
  expect(response.statusCode).toBe(status);
  expect(response.headers['cache-control']).toBe('private, no-store');
  expect(response.headers['content-disposition']).toBeUndefined();
  expect(response.headers['content-type']).toMatch(/^application\/json/);
  expect(response.body).toMatch(/^\{"error":"[a-z_]+"\}$/);
  for (const text of [
    'Earlier draft',
    'Later draft',
    'Résumé',
    'internal failure',
    older.contentHash,
  ])
    expect(response.body).not.toContain(text);
}

describe('planning scope download', () => {
  it('sends exactly the sanitized approved version even with a newer sealed draft', async () => {
    const h = setup();
    const expected = await downloadSealedScopeMarkdown(async () => older, input, approved);
    const response = await h.get();
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(response.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="${expected!.filename}"`,
    );
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.rawPayload).toEqual(Buffer.from(expected!.content));
    expect(response.body).toContain('Earlier draft &lt;script&gt;');
    expect(response.body).not.toContain('Later draft');
    expect(h.audit.writeTenant).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'session', scope: 'repository', outcome: 'allow' }),
      expect.any(AbortSignal),
    );
    expect(h.currentAccess).toHaveBeenCalledWith(expect.anything(), principal, input);
    expect(h.verifyApproval).toHaveBeenCalledWith(input);
    expect(h.readScope).toHaveBeenCalledExactlyOnceWith(input);
  });

  it.each([
    ['missing hook', false, principal],
    ['anonymous', true, null],
    ['foreign tenant', true, { ...principal, tenantId: randomUUID() }],
    ['wrong grant', true, { ...principal, actions: ['review_read'] }],
    ['non-user', true, { ...principal, actor: { type: 'system', id: principal.actor.id } }],
  ] as const)('requires the shared verified user session (%s)', async (_, hook, actor) => {
    const h = setup(hook);
    h.resolve.mockResolvedValue(actor);
    denied(await h.get());
    expect(h.currentAccess).not.toHaveBeenCalled();
    expect(h.verifyApproval).not.toHaveBeenCalled();
    expect(h.readScope).not.toHaveBeenCalled();
  });

  it('stops before consulting the planner if the shared audit fails', async () => {
    const h = setup();
    h.audit.writeTenant.mockRejectedValue(new Error('internal failure'));
    denied(await h.get(), 503);
    expect(h.currentAccess).not.toHaveBeenCalled();
    expect(h.readScope).not.toHaveBeenCalled();
  });

  it.each([
    '',
    '?version=0',
    '?version=01',
    '?version=1.5',
    '?version=2147483648',
    '?version=1&version=2',
    '?version=1&approved=true',
  ])('rejects ambiguous or invalid selectors %s', async (query) => {
    const h = setup();
    denied(await h.get(path + query), 400);
    expect(h.currentAccess).not.toHaveBeenCalled();
    expect(h.readScope).not.toHaveBeenCalled();
  });

  it('does not look up approval for a foreign repository', async () => {
    const h = setup();
    denied(await h.get(path.replace(input.repositoryId, randomUUID()) + '?version=1'));
    expect(h.verifyApproval).not.toHaveBeenCalled();
    expect(h.readScope).not.toHaveBeenCalled();
  });

  it('checks the snapshot against independently verified session, app and installation data', async () => {
    const h = setup();
    const { access, snapshot } = h;
    const review = { ...scope, appNamespace: 'review' as const };
    const otherUser = { ...scope, githubUserId: '987' };
    const otherTenant = { ...scope, tenantId: randomUUID() };
    for (const invalid of [
      null,
      ...[review, otherUser, otherTenant].map((wrong) => ({
        ...access,
        scope: wrong,
        snapshot: { ...snapshot, scope: wrong },
      })),
      ...[
        null,
        { state: 'unavailable', scope },
        { ...snapshot, scope: { ...scope, sessionId: randomUUID() } },
        { ...snapshot, scope: { ...scope, githubAppId: '987' } },
        { ...snapshot, repositories: [repository, repository] },
        { ...snapshot, repositories: [{ ...repository, installationId: randomUUID() }] },
        { ...snapshot, observedAtMs: snapshot.observedAtMs + 30_000 },
        { ...snapshot, expiresAtMs: snapshot.observedAtMs + 300_001 },
      ].map((value) => ({ ...access, snapshot: value })),
    ]) {
      h.currentAccess.mockResolvedValueOnce(invalid);
      denied(await h.get());
    }
    expect(h.verifyApproval).not.toHaveBeenCalled();
    expect(h.readScope).not.toHaveBeenCalled();
  });

  it('refuses the newer version and a binding for another planning session before storage', async () => {
    const h = setup();
    denied(await h.get(path + '?version=2'));
    expect(h.verifyApproval).toHaveBeenCalledWith({ ...input, version: 2 });
    denied(await h.get(path.replace(input.sessionId, randomUUID()) + '?version=1'));
    expect(h.readScope).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...older, draftId: randomUUID() },
    { ...older, contentHash: newer.contentHash },
  ])('withholds an absent seal or mismatched retained binding (%#)', async (result) => {
    const h = setup();
    h.readScope.mockResolvedValue(result);
    denied(await h.get());
    expect(h.readScope).toHaveBeenCalledExactlyOnceWith(input);
  });

  it('withholds the rendered attachment when access changes during a pending read', async () => {
    const h = setup();
    let release!: (draft: RetainedPlannerScope) => void;
    const started = new Promise<void>((resolve) => {
      h.readScope.mockImplementationOnce(
        () =>
          new Promise((finish) => {
            release = finish;
            resolve();
          }),
      );
    });
    const response = h.get();
    await started;
    h.snapshot.repositories = [];
    denied(await h.get());
    expect(h.readScope).toHaveBeenCalledOnce();
    release(older);
    denied(await response);
  });

  it('stops before reading if access is revoked during approval verification', async () => {
    const h = setup();
    h.verifyApproval.mockImplementationOnce(async () => {
      h.currentAccess.mockResolvedValue(null);
      return approved;
    });
    denied(await h.get());
    expect(h.readScope).not.toHaveBeenCalled();
  });

  it('rejects a replacement login even with the same repository and user', async () => {
    const h = setup();
    h.readScope.mockImplementationOnce(async () => {
      const replacement = { ...scope, sessionId: randomUUID() };
      h.currentAccess.mockResolvedValue({
        ...h.access,
        scope: replacement,
        snapshot: { ...h.snapshot, scope: replacement },
      });
      return older;
    });
    denied(await h.get());
    expect(h.readScope).toHaveBeenCalledOnce();
  });

  it('checks the exclusive expiry again after rendering', async () => {
    const h = setup();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(h.snapshot.observedAtMs);
    h.readScope.mockImplementationOnce(async () => {
      clock.mockReturnValue(h.snapshot.expiresAtMs);
      return older;
    });
    denied(await h.get());
    expect(h.readScope).toHaveBeenCalledOnce();
  });

  it('pins approval across the read and refuses revocation or replacement', async () => {
    const h = setup();
    const binding = { ...approved };
    h.verifyApproval.mockResolvedValue(binding);
    h.readScope.mockImplementationOnce(async () => {
      binding.contentHash = newer.contentHash;
      return older;
    });
    denied(await h.get());
    h.verifyApproval.mockResolvedValueOnce(approved).mockResolvedValueOnce(null);
    denied(await h.get());
    expect(h.readScope).toHaveBeenCalledTimes(2);
  });

  it('withholds the rendered document if the final snapshot lookup fails', async () => {
    const h = setup();
    h.readScope.mockImplementationOnce(async () => {
      h.currentAccess.mockRejectedValue(new Error('internal failure'));
      return older;
    });
    denied(await h.get(), 503);
  });

  it.each(['currentAccess', 'verifyApproval', 'readScope'] as const)(
    'sanitizes %s failure',
    async (port) => {
      const h = setup();
      h[port].mockRejectedValue(new Error('internal failure Earlier draft'));
      denied(await h.get(), 503);
      if (port !== 'readScope') expect(h.readScope).not.toHaveBeenCalled();
    },
  );
});
