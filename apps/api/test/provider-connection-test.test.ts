import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';

const tenant = randomUUID();
const modelId = randomUUID();
const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
function setup(allowed = true, principalTenant = tenant) {
  const probe = vi.fn().mockResolvedValue({ secret: 'synthetic-secret' });
  const authorize = vi.fn().mockResolvedValue(allowed);
  const audit = {
    writeTenant: vi.fn().mockResolvedValue(undefined),
    writeSecurity: vi.fn().mockResolvedValue(undefined),
  };
  const app = buildApp({
    config,
    authorization: {
      audit,
      resolve: async () => ({
        tenantId: principalTenant,
        actor: { type: 'user', id: 'user' },
        actions: ['session'],
      }),
    },
    providerConnectionTest: { authorize, probe },
  });
  const request = (payload: Record<string, unknown> = { modelId, modelVersion: 1 }) =>
    app.inject({
      method: 'POST',
      url: '/provider-connections/test',
      headers: { 'x-tenant-id': tenant },
      payload,
    });
  return { app, probe, authorize, audit, request };
}

describe('provider connection test endpoint', () => {
  it('is absent without trusted composition', async () => {
    const app = buildApp({ config });
    expect(
      (await app.inject({ method: 'POST', url: '/provider-connections/test' })).statusCode,
    ).toBe(404);
    await app.close();
  });
  it('keeps workflow validation separately guarded when provider tests are enabled', async () => {
    const { app, audit, request, probe } = setup();
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/workflow-versions/validate',
        headers: { 'x-tenant-id': tenant },
        payload: {},
      });
      expect(response.statusCode).toBe(403);
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'workflow_validate', outcome: 'deny' }),
        expect.any(AbortSignal),
      );
      expect(probe).not.toHaveBeenCalled();
      expect((await request()).statusCode).toBe(200);
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'provider_connection_test', outcome: 'allow' }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });
  it('returns only a fixed result after both permission checks and the probe', async () => {
    const h = setup();
    const response = await h.request();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'passed' });
    expect(h.probe).toHaveBeenCalledWith(
      tenant,
      { modelId, modelVersion: 1 },
      expect.any(AbortSignal),
    );
    expect(JSON.stringify(response.json())).not.toContain('secret');
    await h.app.close();
  });
  it('denies different tenants and missing dedicated permission without a probe', async () => {
    for (const h of [setup(true, randomUUID()), setup(false)]) {
      expect((await h.request()).statusCode).toBe(403);
      expect(h.probe).not.toHaveBeenCalled();
      await h.app.close();
    }
  });
  it('rejects secret-bearing and malformed bodies without a probe', async () => {
    const h = setup();
    for (const input of [
      { modelId, modelVersion: 1, key: 'synthetic-secret' },
      { modelId, modelVersion: 0 },
      { modelId: 'synthetic-secret', modelVersion: 1 },
    ]) {
      const response = await h.request(input);
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain('synthetic-secret');
    }
    expect(h.probe).not.toHaveBeenCalled();
    await h.app.close();
  });
  it('sanitizes permission and probe failures', async () => {
    for (const failure of ['authorize', 'probe'] as const) {
      const h = setup();
      h[failure].mockRejectedValue(new Error('synthetic-secret'));
      const response = await h.request();
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('synthetic-secret');
      if (failure === 'authorize') expect(h.probe).not.toHaveBeenCalled();
      await h.app.close();
    }
  });
  it('requires the authorization audit to commit before the dedicated check', async () => {
    const probe = vi.fn();
    const authorize = vi.fn();
    const app = buildApp({
      config,
      authorization: {
        audit: {
          writeTenant: vi.fn().mockRejectedValue(new Error('synthetic-secret')),
          writeSecurity: vi.fn(),
        },
        resolve: async () => ({
          tenantId: tenant,
          actor: { type: 'user', id: 'user' },
          actions: ['session'],
        }),
      },
      providerConnectionTest: { authorize, probe },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/provider-connections/test',
      headers: { 'x-tenant-id': tenant },
      payload: { modelId, modelVersion: 1 },
    });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('synthetic-secret');
    expect(authorize).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    await app.close();
  });
  it('bounds concurrent probes and holds slots until underlying work settles', async () => {
    const h = setup();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    h.probe.mockReturnValue(pending);
    const requests = Array.from({ length: 16 }, () => h.request());
    await vi.waitFor(() => expect(h.probe).toHaveBeenCalledTimes(16));
    expect((await h.request()).statusCode).toBe(503);
    finish();
    expect((await Promise.all(requests)).every((response) => response.statusCode === 200)).toBe(
      true,
    );
    await h.app.close();
  });
  it('commits the dedicated decision for the verified actor before probing', async () => {
    for (const allowed of [true, false]) {
      const h = setup(allowed);
      let commit!: () => void;
      const pending = new Promise<void>((resolve) => {
        commit = resolve;
      });
      h.audit.writeTenant
        .mockImplementationOnce(async () => {})
        .mockImplementationOnce(() => pending);
      const response = h.request();
      await vi.waitFor(() => expect(h.audit.writeTenant).toHaveBeenCalledTimes(2));
      expect(h.probe).not.toHaveBeenCalled();
      expect(h.audit.writeTenant.mock.calls[1]![0]).toEqual({
        id: expect.any(String),
        tenantId: tenant,
        actor: { type: 'user', id: 'user' },
        action: 'provider_connection_test',
        scope: 'tenant',
        outcome: allowed ? 'allow' : 'deny',
        reason: allowed ? 'permitted' : 'access_denied',
      });
      commit();
      expect((await response).statusCode).toBe(allowed ? 200 : 403);
      expect(h.probe).toHaveBeenCalledTimes(allowed ? 1 : 0);
      await h.app.close();
    }
  });
  it('fails closed if the dedicated audit fails', async () => {
    const h = setup();
    h.audit.writeTenant.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('secret'));
    expect((await h.request()).statusCode).toBe(503);
    expect(h.probe).not.toHaveBeenCalled();
    await h.app.close();
  });
  it('does not probe after a client disconnects during authorization', async () => {
    const h = setup();
    let finish!: (allowed: boolean) => void;
    h.authorize.mockReturnValue(
      new Promise<boolean>((resolve) => {
        finish = resolve;
      }),
    );
    const address = await h.app.listen({ port: 0, host: '127.0.0.1' });
    const req = httpRequest(`${address}/provider-connections/test`, {
      method: 'POST',
      headers: { 'x-tenant-id': tenant, 'content-type': 'application/json' },
    });
    req.on('error', () => {});
    req.end(JSON.stringify({ modelId, modelVersion: 1 }));
    await vi.waitFor(() => expect(h.authorize).toHaveBeenCalled());
    const signal = h.authorize.mock.calls[0]![3] as AbortSignal;
    req.destroy();
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    finish(true);
    await vi.waitFor(() => expect(h.audit.writeTenant).toHaveBeenCalledTimes(1));
    expect(h.probe).not.toHaveBeenCalled();
    await h.app.close();
  });
  it('holds all slots after the HTTP deadline until probe work finishes', async () => {
    const h = setup();
    const originalSetTimeout = globalThis.setTimeout;
    const clock = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((fn: () => void, ms?: number) =>
        originalSetTimeout(fn, ms === 30_000 ? 1000 : ms)) as typeof setTimeout);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    h.probe.mockReturnValue(pending);
    const requests = Array.from({ length: 16 }, () => h.request());
    await vi.waitFor(() => expect(h.probe).toHaveBeenCalledTimes(16));
    try {
      expect((await Promise.all(requests)).every((response) => response.statusCode === 503)).toBe(
        true,
      );
      expect((await h.request()).statusCode).toBe(503);
      h.probe.mockResolvedValue(undefined);
      finish();
      expect((await h.request()).statusCode).toBe(200);
    } finally {
      clock.mockRestore();
      finish();
      await h.app.close();
    }
  });
});

it('uses the same principal snapshot for both audit decisions', async () => {
  const principal = {
    tenantId: tenant,
    actor: { type: 'user' as const, id: 'original' },
    actions: ['session' as const],
  };
  let commit!: () => void;
  const pending = new Promise<void>((resolve) => {
    commit = resolve;
  });
  const events: Array<{ actor: { id: string } }> = [];
  const audit = {
    writeTenant: vi.fn(async (event) => {
      events.push({ actor: { id: event.actor.id } });
      if (events.length === 1) await pending;
    }),
    writeSecurity: vi.fn(),
  };
  const app = buildApp({
    config,
    authorization: { audit, resolve: async () => principal },
    providerConnectionTest: { authorize: async () => true, probe: async () => {} },
  });
  const response = app.inject({
    method: 'POST',
    url: '/provider-connections/test',
    headers: { 'x-tenant-id': tenant },
    payload: { modelId, modelVersion: 1 },
  });
  await vi.waitFor(() => expect(events).toHaveLength(1));
  principal.actor.id = 'changed';
  principal.actions.length = 0;
  principal.tenantId = randomUUID();
  commit();
  expect((await response).statusCode).toBe(200);
  expect(events.map((event) => event.actor.id)).toEqual(['original', 'original']);
  await app.close();
});
