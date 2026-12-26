import { randomUUID } from 'node:crypto';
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
  return { app, probe, authorize, request };
}

describe('provider connection test endpoint', () => {
  it('is absent without trusted composition', async () => {
    const app = buildApp({ config });
    expect(
      (await app.inject({ method: 'POST', url: '/provider-connections/test' })).statusCode,
    ).toBe(404);
    await app.close();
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
});
