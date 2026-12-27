import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { openTenantDatabase, writeTenantAuthorization } from '@ctr/db';
import { buildApp } from '../src/app.js';

const { Pool } = createRequire(import.meta.resolve('@ctr/db'))('pg') as {
  Pool: {
    prototype: { connect: (callback: (error: Error | null, client: unknown) => void) => void };
  };
};
const tenant = randomUUID();
const modelId = randomUUID();

describe('connection test queued checkout ownership', () => {
  for (const stage of ['audit', 'registry'] as const) {
    it(`retains slots after disconnect during ${stage} checkout`, async () => {
      const waiting: Array<(client: unknown) => void> = [];
      const connect = vi.spyOn(Pool.prototype, 'connect').mockImplementation((callback) => {
        waiting.push((client) => callback(null, client));
      });
      const db = openTenantDatabase({ connectionString: 'postgresql://example.invalid/test' });
      const releases = vi.fn();
      let queue = true;
      const audit = {
        writeTenant: vi.fn(async (event, signal) => {
          if (event.action === 'provider_connection_test' && stage === 'audit' && queue)
            await writeTenantAuthorization(db, event, signal);
        }),
        writeSecurity: vi.fn(),
      };
      const probe = vi.fn(async (_tenant, _reference, signal) => {
        if (stage === 'registry' && queue) await db.transaction(tenant, async () => {}, signal);
      });
      const app = buildApp({
        config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
        authorization: {
          audit,
          resolve: async () => ({
            tenantId: tenant,
            actor: { type: 'user', id: 'user' },
            actions: ['session'],
          }),
        },
        providerConnectionTest: { authorize: async () => true, probe },
      });
      try {
        const address = await app.listen({ port: 0, host: '127.0.0.1' });
        const requests = Array.from({ length: 16 }, () => {
          const req = httpRequest(`${address}/provider-connections/test`, {
            method: 'POST',
            headers: { 'x-tenant-id': tenant, 'content-type': 'application/json' },
          });
          req.on('error', () => {});
          req.end(JSON.stringify({ modelId, modelVersion: 1 }));
          return req;
        });
        await vi.waitFor(() => expect(waiting).toHaveLength(16));
        requests.forEach((req) => req.destroy());
        await vi.waitFor(() => expect(requests.every((req) => req.destroyed)).toBe(true));
        // Allow the server to observe each socket close before checking capacity.
        await vi.waitFor(() => {
          const calls =
            stage === 'audit'
              ? audit.writeTenant.mock.calls
                  .filter(([event]) => event.action === 'provider_connection_test')
                  .map(([, signal]) => signal)
              : probe.mock.calls.map(([, , signal]) => signal);
          expect(calls.every((signal) => signal?.aborted)).toBe(true);
        });
        const extra = () =>
          app.inject({
            method: 'POST',
            url: '/provider-connections/test',
            headers: { 'x-tenant-id': tenant },
            payload: { modelId, modelVersion: 1 },
          });
        expect((await extra()).statusCode).toBe(503);
        expect(waiting).toHaveLength(16);
        for (const resolve of waiting) {
          const client = Object.assign(new EventEmitter(), { release: releases });
          resolve(client);
        }
        await vi.waitFor(() => expect(releases).toHaveBeenCalledTimes(16));
        queue = false;
        await vi.waitFor(async () => expect((await extra()).statusCode).toBe(200));
      } finally {
        connect.mockRestore();
        await app.close();
        await db.close();
      }
    });
  }
});
