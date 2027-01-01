import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type {
  AuthorizationOptions,
  AuthorizationTarget,
  ProtectedAction,
  VerifiedPrincipal,
} from '../src/authorization.js';

const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
const HEAD_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEAD_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

interface MutableTarget {
  tenantId: string;
  scope: 'tenant' | 'repository';
  headSha?: string;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function setup(options: {
  target: () => AuthorizationTarget;
  action?: ProtectedAction;
  resolve?: AuthorizationOptions['resolve'];
}) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const effect = vi.fn().mockReturnValue({ ok: true });
  const app = buildApp({
    config,
    authorization: { audit, ...(options.resolve ? { resolve: options.resolve } : {}) },
  });
  app.post(
    '/snapshot',
    {
      config: {
        authorization: {
          kind: 'protected',
          action: options.action ?? 'review',
          target: options.target,
        },
      },
    },
    effect,
  );
  return { app, audit, effect };
}

describe('authorization target snapshot binding', () => {
  it('keeps a tenant mismatch denied when the caller mutates target.tenantId while resolving', async () => {
    const initialTenantId = randomUUID();
    const principalTenantId = randomUUID();
    const mutable: MutableTarget = {
      tenantId: initialTenantId,
      scope: 'repository',
      headSha: HEAD_A,
    };
    const deferred = createDeferred<VerifiedPrincipal | null>();
    const resolve = vi.fn(() => deferred.promise);
    const { app, audit, effect } = setup({ target: () => mutable, resolve });

    try {
      const responsePromise = app.inject({ method: 'POST', url: '/snapshot' });
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());

      // Caller mutates target to match the principal's tenant, scope and a different head while waiting.
      mutable.tenantId = principalTenantId;
      mutable.scope = 'tenant';
      mutable.headSha = HEAD_B;

      deferred.resolve({
        tenantId: principalTenantId,
        actor: { type: 'user', id: 'verified:1' },
        actions: ['review'],
      });

      const response = await responsePromise;
      expect(response.statusCode).toBe(403);
      expect(effect).not.toHaveBeenCalled();
      expect(audit.writeSecurity).not.toHaveBeenCalled();
      expect(audit.writeTenant).toHaveBeenCalledOnce();
      const [event] = audit.writeTenant.mock.calls[0]!;
      expect(event).toMatchObject({
        tenantId: principalTenantId,
        actor: { type: 'user', id: 'verified:1' },
        action: 'review',
        scope: 'repository',
        outcome: 'deny',
        reason: 'tenant_mismatch',
      });
      // Cross-tenant denials must omit headSha.
      expect(event).not.toHaveProperty('headSha');
    } finally {
      await app.close();
    }
  });

  it('uses the original scope and headSha on allow even if the target is mutated while resolving', async () => {
    const tenantId = randomUUID();
    const mutable: MutableTarget = {
      tenantId,
      scope: 'repository',
      headSha: HEAD_A,
    };
    const deferred = createDeferred<VerifiedPrincipal | null>();
    const resolve = vi.fn(() => deferred.promise);
    const { app, audit, effect } = setup({ target: () => mutable, resolve });

    try {
      const responsePromise = app.inject({ method: 'POST', url: '/snapshot' });
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());

      mutable.tenantId = randomUUID();
      mutable.scope = 'tenant';
      mutable.headSha = HEAD_B;

      deferred.resolve({
        tenantId,
        actor: { type: 'user', id: 'verified:2' },
        actions: ['review'],
      });

      const response = await responsePromise;
      expect(response.statusCode).toBe(200);
      expect(effect).toHaveBeenCalledOnce();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          actor: { type: 'user', id: 'verified:2' },
          action: 'review',
          scope: 'repository',
          headSha: HEAD_A,
          outcome: 'allow',
          reason: 'permitted',
        }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });

  it('uses the original scope and headSha on same-tenant permission denial when mutated while resolving', async () => {
    const tenantId = randomUUID();
    const mutable: MutableTarget = {
      tenantId,
      scope: 'repository',
      headSha: HEAD_A,
    };
    const deferred = createDeferred<VerifiedPrincipal | null>();
    const resolve = vi.fn(() => deferred.promise);
    const { app, audit, effect } = setup({
      action: 'tech_writer',
      target: () => mutable,
      resolve,
    });

    try {
      const responsePromise = app.inject({ method: 'POST', url: '/snapshot' });
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());

      mutable.scope = 'tenant';
      mutable.headSha = HEAD_B;

      deferred.resolve({
        tenantId,
        actor: { type: 'user', id: 'verified:3' },
        actions: ['review'],
      });

      const response = await responsePromise;
      expect(response.statusCode).toBe(403);
      expect(effect).not.toHaveBeenCalled();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          actor: { type: 'user', id: 'verified:3' },
          action: 'tech_writer',
          scope: 'repository',
          headSha: HEAD_A,
          outcome: 'deny',
          reason: 'access_denied',
        }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });

  it('uses the original scope for unauthenticated security denials when mutated while resolving', async () => {
    const tenantId = randomUUID();
    const mutable: MutableTarget = {
      tenantId,
      scope: 'repository',
      headSha: HEAD_A,
    };
    const deferred = createDeferred<VerifiedPrincipal | null>();
    const resolve = vi.fn(() => deferred.promise);
    const { app, audit, effect } = setup({ target: () => mutable, resolve });

    try {
      const responsePromise = app.inject({ method: 'POST', url: '/snapshot' });
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());

      mutable.scope = 'tenant';
      mutable.headSha = HEAD_B;

      deferred.resolve(null);

      const response = await responsePromise;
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
    } finally {
      await app.close();
    }
  });

  it('reads target getters only once before awaiting the resolver', async () => {
    const tenantId = randomUUID();
    const tenantReads = vi.fn(() => tenantId);
    const scopeReads = vi.fn(() => 'repository' as const);
    const headReads = vi.fn(() => HEAD_A);
    const target: AuthorizationTarget = {
      get tenantId() {
        return tenantReads();
      },
      get scope() {
        return scopeReads();
      },
      get headSha() {
        return headReads();
      },
    };
    const { app, audit, effect } = setup({
      target: () => target,
      resolve: async () => ({
        tenantId,
        actor: { type: 'user', id: 'verified:4' },
        actions: ['review'],
      }),
    });

    try {
      const response = await app.inject({ method: 'POST', url: '/snapshot' });
      expect(response.statusCode).toBe(200);
      expect(effect).toHaveBeenCalledOnce();
      expect(tenantReads).toHaveBeenCalledOnce();
      expect(scopeReads).toHaveBeenCalledOnce();
      expect(headReads).toHaveBeenCalledOnce();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          scope: 'repository',
          headSha: HEAD_A,
          outcome: 'allow',
        }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });

  it('does not attach headSha when the original target omitted it even if added while resolving', async () => {
    const tenantId = randomUUID();
    const mutable: MutableTarget = {
      tenantId,
      scope: 'tenant',
    };
    const deferred = createDeferred<VerifiedPrincipal | null>();
    const resolve = vi.fn(() => deferred.promise);
    const { app, audit, effect } = setup({ target: () => mutable, resolve });

    try {
      const responsePromise = app.inject({ method: 'POST', url: '/snapshot' });
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());

      mutable.headSha = HEAD_B;

      deferred.resolve({
        tenantId,
        actor: { type: 'user', id: 'verified:5' },
        actions: ['review'],
      });

      const response = await responsePromise;
      expect(response.statusCode).toBe(200);
      expect(effect).toHaveBeenCalledOnce();
      const [event] = audit.writeTenant.mock.calls[0]!;
      expect(event).toMatchObject({
        tenantId,
        scope: 'tenant',
        outcome: 'allow',
        reason: 'permitted',
      });
      expect(event).not.toHaveProperty('headSha');
    } finally {
      await app.close();
    }
  });
});
