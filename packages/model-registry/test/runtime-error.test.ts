import { describe, expect, it } from 'vitest';
import { RegistryRuntimeError as PublicRegistryRuntimeError } from '../src/index.js';
import { RegistryRuntimeError } from '../src/runtime-error.js';
import { RegistryRuntimeError as RuntimeRegistryRuntimeError } from '../src/runtime.js';

describe('registry runtime error compatibility', () => {
  it('preserves one constructor through the runtime and public entry points', () => {
    expect(RuntimeRegistryRuntimeError).toBe(RegistryRuntimeError);
    expect(PublicRegistryRuntimeError).toBe(RegistryRuntimeError);
    const error = new RegistryRuntimeError('credentials_unavailable');
    expect(error).toBeInstanceOf(RuntimeRegistryRuntimeError);
    expect(error).toBeInstanceOf(PublicRegistryRuntimeError);
    expect(error).toMatchObject({
      name: 'RegistryRuntimeError',
      reason: 'credentials_unavailable',
      message: 'Registry invocation credentials_unavailable',
      providerFailure: undefined,
    });
    expect(error).not.toHaveProperty('cause');
  });
});
