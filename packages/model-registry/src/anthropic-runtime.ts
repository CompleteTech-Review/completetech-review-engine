import type { ModelRegistryStore } from '@ctr/db';
import { AnthropicProviderAdapter, getAnthropicTextModelProfile } from '@ctr/provider-runtime';
import { RegistryRuntime, RegistryRuntimeError } from './runtime.js';
import { mountedCredentialResolver } from './mounted-credential.js';

/** Trusted deployment settings. This constructor creates no approval and reads no key. */
export function createAnthropicRegistryRuntime(
  store: ModelRegistryStore,
  configuration: {
    readonly contractVersion: string;
    readonly contractSha256: string;
    readonly credentialReference: string;
    readonly credentialFile: string;
  },
): RegistryRuntime {
  if (
    !/^[a-z0-9][a-z0-9._/-]{0,63}$/.test(configuration.contractVersion) ||
    !/^sha256:[a-f0-9]{64}$/.test(configuration.contractSha256)
  )
    throw new RegistryRuntimeError('terms_not_current');
  return new RegistryRuntime({
    store,
    timeoutMs: 30_000,
    providers: [
      {
        providerId: 'anthropic',
        endpointOrigin: 'https://api.anthropic.com',
        requiresCredential: true,
        activationContract: {
          version: configuration.contractVersion,
          sha256: configuration.contractSha256,
        },
        modelProfile: getAnthropicTextModelProfile,
        createAdapter: async (_connection, credential, _signal, context) => {
          if (credential === undefined) throw new RegistryRuntimeError('credentials_unavailable');
          return new AnthropicProviderAdapter({ apiKey: credential, authorize: context.authorize });
        },
      },
    ],
    resolveCredential: mountedCredentialResolver({
      reference: configuration.credentialReference,
      path: configuration.credentialFile,
    }),
  });
}
