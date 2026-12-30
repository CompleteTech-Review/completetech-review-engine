import { RegistryRuntimeError } from './runtime-error.js';
import type { TenantCredentialRequest } from './runtime.js';

/** A trusted vault adapter must verify that the pinned connection belongs to tenantId. */
export interface TenantCredentialVault {
  resolveOwnedConnection(request: TenantCredentialRequest): Promise<string | undefined>;
}

/** Builds the opt-in resolver used by RegistryRuntime; failures expose no vault details. */
export function tenantCredentialResolver(
  vault: TenantCredentialVault,
): (request: TenantCredentialRequest) => Promise<string> {
  return async (request) => {
    if (
      !request.tenantId ||
      !request.connectionId ||
      !Number.isSafeInteger(request.connectionVersion) ||
      request.connectionVersion < 1 ||
      !/^vault:\/\/[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(request.reference)
    )
      throw new RegistryRuntimeError('credentials_unavailable');
    if (request.signal.aborted) throw new RegistryRuntimeError('cancelled');
    try {
      const credential = await vault.resolveOwnedConnection(Object.freeze({ ...request }));
      if (request.signal.aborted) throw new RegistryRuntimeError('cancelled');
      if (typeof credential !== 'string' || credential.length < 1 || credential.length > 16_384)
        throw new RegistryRuntimeError('credentials_unavailable');
      return credential;
    } catch (error) {
      if (request.signal.aborted) throw new RegistryRuntimeError('cancelled');
      if (error instanceof RegistryRuntimeError) throw error;
      throw new RegistryRuntimeError('credentials_unavailable');
    }
  };
}
