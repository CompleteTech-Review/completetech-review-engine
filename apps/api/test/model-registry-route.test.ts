import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AuthorizationAuditStore } from '@ctr/db';
import { registerAuthorization } from '../src/authorization.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import { registerModelRegistryRoute } from '../src/model-registry-route.js';
import type { ModelRegistryRouteAuthority } from '../src/model-registry-route.js';
import type { CatalogItem } from '../src/model-registry-catalog.js';

const tenant = randomUUID();
const item: CatalogItem = { modelId: 'model-a', modelVersion: 1, capabilities: ['streaming'] };
function setup() {
  let current: VerifiedPrincipal | null = {
    tenantId: tenant,
    actor: { type: 'user', id: 'actor-a' },
    actions: ['session'],
  };
  const catalog = { list: vi.fn(async () => [item]) };
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const authority: ModelRegistryRouteAuthority = {
    serializedRead: vi.fn(async ({ read }) => ({ committed: true as const, items: await read() })),
    denial: vi.fn().mockResolvedValue({ committed: true as const }),
  };
  const app = Fastify();
  registerAuthorization(app, { audit, resolve: async () => current });
  registerModelRegistryRoute(app, { catalog, authority });
  return {
    app,
    catalog,
    authority,
    audit,
    setPrincipal: (value: VerifiedPrincipal | null) => {
      current = value;
    },
  };
}

describe('test-only model registry route', () => {
  it('requires the protected session hook and binds the grant read to the verified caller', async () => {
    const state = setup();
    try {
      const a = await state.app.inject({
        url: '/model-registry',
        headers: { 'x-tenant-id': tenant },
      });
      expect(a.statusCode).toBe(200);
      expect(a.headers['cache-control']).toBe('no-store');
      expect(a.json()).toEqual({ models: [item] });
      expect(state.authority.serializedRead).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: tenant,
          actorId: 'actor-a',
          signal: expect.any(AbortSignal),
          read: expect.any(Function),
        }),
      );
      state.setPrincipal({
        tenantId: tenant,
        actor: { type: 'user', id: 'actor-b' },
        actions: ['session'],
      });
      const b = await state.app.inject({
        url: '/model-registry',
        headers: { 'x-tenant-id': tenant },
      });
      expect(b.statusCode).toBe(200);
      expect(state.authority.serializedRead).toHaveBeenLastCalledWith(
        expect.objectContaining({ actorId: 'actor-b' }),
      );
    } finally {
      await state.app.close();
    }
  });

  it('does not return a revoked or expired decision and commits its denial before responding', async () => {
    for (const revoked of ['before', 'during']) {
      const state = setup();
      state.authority.serializedRead = vi.fn(async ({ read }) => {
        if (revoked === 'before') throw new Error('revoked');
        const result = await read();
        throw new Error(`revoked during ${result.length}`);
      });
      try {
        const response = await state.app.inject({
          url: '/model-registry',
          headers: { 'x-tenant-id': tenant },
        });
        expect(response.statusCode).toBe(403);
        expect(response.json()).toEqual({ error: 'access_denied' });
        expect(response.headers['cache-control']).toBe('no-store');
        expect(state.authority.denial).toHaveBeenCalledOnce();
      } finally {
        await state.app.close();
      }
    }
  });

  it('returns an audited empty permitted set and excludes private fields', async () => {
    const state = setup();
    state.catalog.list.mockResolvedValue([]);
    try {
      const response = await state.app.inject({
        url: '/model-registry',
        headers: { 'x-tenant-id': tenant },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ models: [] });
      expect(JSON.stringify(response.json())).not.toMatch(/endpoint|vault|tenantId|actorId/);
    } finally {
      await state.app.close();
    }
  });

  it('withholds results if allow or denial audit fails and denies mismatched tenants', async () => {
    const state = setup();
    state.authority.serializedRead = vi.fn().mockRejectedValue(new Error('audit failure'));
    state.authority.denial = vi.fn().mockRejectedValue(new Error('audit failure'));
    try {
      const failed = await state.app.inject({
        url: '/model-registry',
        headers: { 'x-tenant-id': tenant },
      });
      expect(failed.statusCode).toBe(503);
      expect(failed.json()).toEqual({ error: 'catalog_unavailable' });
      expect(failed.headers['cache-control']).toBe('no-store');
      const mismatch = await state.app.inject({
        url: '/model-registry',
        headers: { 'x-tenant-id': randomUUID() },
      });
      expect(mismatch.statusCode).toBe(403);
    } finally {
      await state.app.close();
    }
  });
});
