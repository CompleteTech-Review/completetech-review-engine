import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { AuthorizationOptions, VerifiedPrincipal } from '../src/authorization.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'verified:42' },
  actions: ['review'],
};
const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
function setup(resolve?: AuthorizationOptions['resolve']) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const app = buildApp({ config, authorization: { audit, ...(resolve ? { resolve } : {}) } });
  const effect = vi.fn().mockReturnValue({ ok: true });
  app.post(
    '/sensitive',
    {
      config: {
        authorization: {
          kind: 'protected',
          action: 'review',
          target: () => ({ tenantId, scope: 'repository' }),
        },
      },
    },
    effect,
  );
  app.get('/forgotten', effect);
  return { app, audit, effect };
}

describe('authorization boundary', () => {
  it('does not authorize from caller-supplied identity or permission claims', async () => {
    const { app, audit, effect } = setup();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/sensitive',
        headers: {
          authorization: 'Bearer fabricated',
          'x-tenant-id': tenantId,
          'x-role': 'org_owner_admin',
        },
      });
      expect(response.statusCode).toBe(403);
      expect(effect).not.toHaveBeenCalled();
      expect(audit.writeTenant).not.toHaveBeenCalled();
      expect(audit.writeSecurity).toHaveBeenCalledWith(
        {
          id: expect.any(String),
          actor: { status: 'unresolved' },
          action: 'review',
          scope: 'repository',
          reason: 'unauthenticated',
        },
        expect.any(AbortSignal),
      );
      expect(JSON.stringify(audit.writeSecurity.mock.calls)).not.toContain('fabricated');
    } finally {
      await app.close();
    }
  });

  it('denies unclassified registered handlers and audits an unknown action', async () => {
    const { app, audit, effect } = setup(async () => principal);
    try {
      expect((await app.inject('/forgotten')).statusCode).toBe(403);
      expect(effect).not.toHaveBeenCalled();
      expect(audit.writeSecurity).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'unknown', reason: 'unknown_action' }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });

  it('commits a tenant allow before invoking its handler', async () => {
    const { app, audit, effect } = setup(async () => principal);
    let release!: () => void;
    audit.writeTenant.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    try {
      const response = app.inject({ method: 'POST', url: '/sensitive' });
      await vi.waitFor(() => expect(audit.writeTenant).toHaveBeenCalled());
      expect(effect).not.toHaveBeenCalled();
      release();
      expect((await response).statusCode).toBe(200);
      expect(effect).toHaveBeenCalledOnce();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          actor: principal.actor,
          outcome: 'allow',
          reason: 'permitted',
        }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });

  it.each([
    ['permission denial', { ...principal, actions: [] }],
    ['cross-tenant request', { ...principal, tenantId: randomUUID() }],
  ] as const)('audits %s without side effects', async (_label, denied) => {
    const { app, audit, effect } = setup(async () => denied);
    try {
      expect((await app.inject({ method: 'POST', url: '/sensitive' })).statusCode).toBe(403);
      expect(effect).not.toHaveBeenCalled();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: denied.tenantId,
          outcome: 'deny',
          reason: denied.tenantId === tenantId ? 'access_denied' : 'tenant_mismatch',
        }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });

  it.each(['tenant', 'security'])('fails closed when %s audit persistence fails', async (kind) => {
    const { app, audit, effect } = setup(kind === 'tenant' ? async () => principal : undefined);
    audit.writeTenant.mockRejectedValue(new Error('secret database URL'));
    audit.writeSecurity.mockRejectedValue(new Error('secret database URL'));
    try {
      const response = await app.inject({ method: 'POST', url: '/sensitive' });
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('secret');
      expect(effect).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('denies malformed resolver claims without trusting or persisting them', async () => {
    for (const malformed of [
      { ...principal, tenantId: 'not-a-tenant' },
      { ...principal, actor: { type: 'user', id: 'untrusted\nactor' } },
      { ...principal, actions: ['admin'] },
    ]) {
      const { app, audit, effect } = setup(async () => malformed as VerifiedPrincipal);
      try {
        expect((await app.inject({ method: 'POST', url: '/sensitive' })).statusCode).toBe(503);
        expect(effect).not.toHaveBeenCalled();
        expect(audit.writeTenant).not.toHaveBeenCalled();
        expect(audit.writeSecurity).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    }
  });

  it('does not expose resolver failures or continue to a protected handler', async () => {
    const { app, audit, effect } = setup(async () => {
      throw new Error('secret identity service');
    });
    try {
      const response = await app.inject({ method: 'POST', url: '/sensitive' });
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('secret');
      expect(effect).not.toHaveBeenCalled();
      expect(audit.writeTenant).not.toHaveBeenCalled();
      expect(audit.writeSecurity).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('bounds unresolved decisions while keeping public traffic available', async () => {
    let release!: (principal: VerifiedPrincipal) => void;
    const pendingPrincipal = new Promise<VerifiedPrincipal>((resolve) => {
      release = resolve;
    });
    const resolve = vi.fn().mockReturnValue(pendingPrincipal);
    const { app, audit, effect } = setup(resolve);
    const pending = Array.from({ length: 128 }, () =>
      app.inject({ method: 'POST', url: '/sensitive' }),
    );
    try {
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(128));
      expect((await app.inject({ method: 'POST', url: '/sensitive' })).statusCode).toBe(503);
      expect((await app.inject('/healthz')).statusCode).toBe(200);
      expect(audit.writeTenant).not.toHaveBeenCalled();
      expect(effect).not.toHaveBeenCalled();
      release(principal);
      expect((await Promise.all(pending)).every((response) => response.statusCode === 200)).toBe(
        true,
      );
      expect(audit.writeTenant).toHaveBeenCalledTimes(128);
      expect(effect).toHaveBeenCalledTimes(128);
    } finally {
      release(principal);
      await Promise.all(pending);
      await app.close();
    }
  }, 10000);

  it('leaves public routes, unmatched paths and webhook signature authentication intact', async () => {
    const { app, audit } = setup();
    try {
      expect((await app.inject('/healthz')).statusCode).toBe(200);
      expect((await app.inject('/missing')).statusCode).toBe(404);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/github/webhooks/review',
            headers: { 'content-type': 'application/json' },
            payload: '{}',
          })
        ).statusCode,
      ).toBe(503);
      expect(audit.writeSecurity).not.toHaveBeenCalled();
      expect(audit.writeTenant).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('expires slow authorization and never invokes the handler after a late audit commit', async () => {
    const { app, audit, effect } = setup(async () => principal);
    let release!: () => void;
    audit.writeTenant.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    try {
      const pending = app.inject({ method: 'POST', url: '/sensitive' });
      await vi.waitFor(() => expect(audit.writeTenant).toHaveBeenCalled());
      expect((await pending).statusCode).toBe(503);
      release();
      await Promise.resolve();
      expect(effect).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await app.close();
    }
  }, 10000);
});
