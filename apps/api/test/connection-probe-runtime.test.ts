import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import type { RegistryConnectionRecord } from '@ctr/db';
import {
  connectionProbeRuntime,
  probeEndpoint,
  probeModelId,
  probeSecret,
  probeTenant,
  providerErrorMarker,
} from './support/connection-probe-runtime.js';

const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'info' });

function setup(options: { grant?: boolean; auditFailure?: boolean } = {}) {
  const registry = connectionProbeRuntime();
  const logs: string[] = [];
  let auditCalls = 0;
  const audit = {
    writeTenant: vi.fn(async () => {
      auditCalls += 1;
      if (options.auditFailure && auditCalls === 2) throw new Error(providerErrorMarker);
    }),
    writeSecurity: vi.fn(async () => {}),
  };
  const authorize = vi.fn(async () => options.grant !== false);
  const app = buildApp({
    config,
    logStream: { write: (chunk) => logs.push(chunk) },
    authorization: {
      audit,
      resolve: async () => ({
        tenantId: probeTenant,
        actor: { type: 'user', id: 'synthetic-user' },
        actions: ['session'],
      }),
    },
    providerConnectionTest: {
      authorize,
      probe: (tenantId, reference, signal) =>
        registry.runtime.probeForConnectionTest(tenantId, reference, signal),
    },
  });
  const request = () =>
    app.inject({
      method: 'POST',
      url: '/provider-connections/test',
      headers: { 'x-tenant-id': probeTenant },
      payload: { modelId: probeModelId, modelVersion: 7 },
    });
  return { app, audit, authorize, logs, registry, request };
}

describe('provider connection HTTP probe through RegistryRuntime', () => {
  it('passes the exact tenant and model revision to the approved local endpoint and records receipt first', async () => {
    const h = setup();
    try {
      const response = await h.request();
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'passed' });
      expect(h.authorize).toHaveBeenCalledWith(
        expect.anything(),
        probeTenant,
        { modelId: probeModelId, modelVersion: 7 },
        expect.any(AbortSignal),
      );
      expect(h.registry.store.getSelection).toHaveBeenCalledWith(
        probeTenant,
        { modelId: probeModelId, modelVersion: 7 },
        expect.any(AbortSignal),
        expect.any(Function),
      );
      expect(h.registry.adapter.invoke).toHaveBeenCalled();
      expect(h.registry.createAdapter).toHaveBeenCalledWith(
        expect.objectContaining({ endpointOrigin: probeEndpoint }),
        probeSecret,
        expect.any(AbortSignal),
        expect.objectContaining({
          tenantId: probeTenant,
          reference: { modelId: probeModelId, modelVersion: 7 },
        }),
      );
      expect(h.registry.adapter.invoke.mock.calls[0]?.[0].model).toBe('synthetic-model-revision-7');
      expect(h.registry.store.recordProbe).toHaveBeenCalledWith(
        probeTenant,
        expect.objectContaining({ modelId: probeModelId, modelVersion: 7, outcome: 'passed' }),
        expect.any(AbortSignal),
        expect.any(Function),
      );
      expect(h.registry.events).toEqual(['adapter', 'receipt']);
      expect(JSON.stringify(response.json())).not.toContain(probeSecret);
      expect(h.logs.join('')).not.toContain(probeEndpoint);
    } finally {
      await h.app.close();
    }
  });

  it('suppresses adapter calls for disabled connections and endpoint mismatches', async () => {
    for (const change of [
      (connection: RegistryConnectionRecord) => ({ ...connection, enabled: false }),
      (connection: RegistryConnectionRecord) => ({
        ...connection,
        endpointOrigin: 'https://other.invalid',
      }),
    ]) {
      const h = setup();
      try {
        const current = (await h.registry.store.getSelection(probeTenant, {
          modelId: probeModelId,
          modelVersion: 7,
        }))!;
        h.registry.select({ ...current, connection: change(current.connection) });
        const response = await h.request();
        expect(response.statusCode).toBe(503);
        expect(h.registry.adapter.invoke).not.toHaveBeenCalled();
        expect(h.registry.store.recordProbe).not.toHaveBeenCalled();
        expect(response.body).not.toContain(probeSecret);
        expect(response.body).not.toContain(probeEndpoint);
      } finally {
        await h.app.close();
      }
    }
  });

  it('suppresses registry and adapter calls when the dedicated grant is denied', async () => {
    const h = setup({ grant: false });
    try {
      const response = await h.request();
      expect(response.statusCode).toBe(403);
      expect(h.registry.store.getSelection).not.toHaveBeenCalled();
      expect(h.registry.adapter.invoke).not.toHaveBeenCalled();
      expect(h.registry.store.recordProbe).not.toHaveBeenCalled();
    } finally {
      await h.app.close();
    }
  });

  it('suppresses all later calls when the audit rejects', async () => {
    const h = setup({ auditFailure: true });
    try {
      const response = await h.request();
      expect(response.statusCode).toBe(503);
      expect(h.authorize).toHaveBeenCalledTimes(1);
      expect(h.registry.store.getSelection).not.toHaveBeenCalled();
      expect(h.registry.adapter.invoke).not.toHaveBeenCalled();
      expect(h.registry.store.recordProbe).not.toHaveBeenCalled();
      expect(response.body).not.toContain(providerErrorMarker);
      expect(h.logs.join('')).not.toContain(providerErrorMarker);
    } finally {
      await h.app.close();
    }
  });

  it('sanitizes receipt write failure after invocation', async () => {
    const h = setup();
    h.registry.store.recordProbe.mockRejectedValueOnce(new Error(providerErrorMarker));
    try {
      const response = await h.request();
      expect(response.statusCode).toBe(503);
      expect(h.registry.adapter.invoke).toHaveBeenCalled();
      expect(h.registry.store.recordProbe).toHaveBeenCalled();
      for (const marker of [probeSecret, probeEndpoint, providerErrorMarker]) {
        expect(response.body).not.toContain(marker);
        expect(h.logs.join('')).not.toContain(marker);
      }
    } finally {
      await h.app.close();
    }
  });
});
