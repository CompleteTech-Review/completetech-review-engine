import type { ProviderErrorKind } from '@ctr/core';

export type RegistryFailure =
  | 'invalid_request'
  | 'unavailable'
  | 'disabled'
  | 'revoked'
  | 'unhealthy'
  | 'unsupported'
  | 'identity_mismatch'
  | 'credentials_unavailable'
  | 'cancelled'
  | 'invocation_failed'
  | 'output_invalid'
  | 'timeout'
  | 'terms_not_current';

export interface RegistryProviderFailure {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly statusCode: number | undefined;
}

export class RegistryRuntimeError extends Error {
  readonly providerFailure: Readonly<RegistryProviderFailure> | undefined;
  constructor(
    readonly reason: RegistryFailure,
    failure?: RegistryProviderFailure,
  ) {
    super(`Registry invocation ${reason}`);
    this.name = 'RegistryRuntimeError';
    this.providerFailure = failure === undefined ? undefined : Object.freeze({ ...failure });
  }
}
