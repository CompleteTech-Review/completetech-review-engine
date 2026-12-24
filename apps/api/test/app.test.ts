import { describe, expect, it } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';

const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });

describe('api', () => {
  it('exposes no Actions upload endpoint without a trusted server configuration', async () => {
    const app = buildApp({ config });
    try {
      const response = await app.inject({ method: 'POST', url: '/evidence/uploads', payload: {} });
      expect(response.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('denies an Actions authorization marker on any other route or method', async () => {
    const app = buildApp({ config });
    const route = { config: { authorization: { kind: 'actions-oidc' as const } } };
    app.post('/different', route, async () => ({ ok: true }));
    app.get('/evidence/uploads', route, async () => ({ ok: true }));
    try {
      for (const request of [
        { method: 'GET', url: '/evidence/uploads' },
        { method: 'POST', url: '/different' },
      ] as const) {
        const response = await app.inject(request);
        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ error: 'authorization_unavailable' });
      }
    } finally {
      await app.close();
    }
  });

  it('reports health', async () => {
    const app = buildApp({ config });
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      service: 'completetech-review-api',
      version: '0.0.0',
    });
    await app.close();
  });

  it('reports readiness without claiming an unconfigured database', async () => {
    const app = buildApp({ config });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: 'ready',
      checks: { database: 'not_configured' },
    });
    await app.close();
  });

  it('reports the database as configured when a DSN is present', async () => {
    const app = buildApp({
      config: parseConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        DATABASE_URL: 'postgres://ctr:ctr@localhost:5432/ctr',
      }),
    });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.json()).toMatchObject({ checks: { database: 'configured' } });
    await app.close();
  });

  it('keeps method and path in 404 responses while excluding the query', async () => {
    const app = buildApp({ config });
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/missing?code=synthetic-secret&state=synthetic-state',
      });
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: 'not_found', message: 'No route for GET /missing' });
    } finally {
      await app.close();
    }
  });

  it('returns a structured 404', async () => {
    const app = buildApp({ config });
    const response = await app.inject({ method: 'GET', url: '/missing' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: 'not_found' });
    await app.close();
  });
});
