import { describe, expect, it, vi } from 'vitest';
import { RegistryRuntimeError } from '../src/runtime-error.js';
import { tenantCredentialResolver } from '../src/tenant-credential.js';

const request = {
  tenantId: 'tenant-a',
  connectionId: 'connection-a',
  connectionVersion: 4,
  reference: 'vault://shared/key',
  signal: new AbortController().signal,
};

describe('tenantCredentialResolver', () => {
  it('forwards the exact tenant and connection pin to the ownership lookup', async () => {
    const resolveOwnedConnection = vi.fn(async () => 'synthetic-key-value');
    const resolve = tenantCredentialResolver({ resolveOwnedConnection });
    await expect(resolve(request)).resolves.toBe('synthetic-key-value');
    expect(resolveOwnedConnection).toHaveBeenCalledWith(request);
  });

  it('fails closed when the lookup does not find an owned credential', async () => {
    const resolve = tenantCredentialResolver({ resolveOwnedConnection: async () => undefined });
    await expect(resolve(request)).rejects.toMatchObject({ reason: 'credentials_unavailable' });
  });

  it('sanitizes vault errors and rejects already cancelled requests before lookup', async () => {
    const secret = 'synthetic-private-value';
    const resolveOwnedConnection = vi.fn(async () => {
      throw new Error(secret);
    });
    const resolve = tenantCredentialResolver({ resolveOwnedConnection });
    const failed = await resolve(request).catch((error: unknown) => error);
    expect(String(failed)).not.toContain(secret);
    expect(failed).toBeInstanceOf(RegistryRuntimeError);
    const controller = new AbortController();
    controller.abort();
    await expect(resolve({ ...request, signal: controller.signal })).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(resolveOwnedConnection).toHaveBeenCalledTimes(1);
  });
});
