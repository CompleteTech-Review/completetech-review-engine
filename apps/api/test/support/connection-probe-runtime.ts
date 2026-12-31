import { createHash, randomUUID } from 'node:crypto';
import type {
  ModelRegistryStore,
  RegistryModelReference,
  RegistryProbeInput,
  RegistrySelection,
  TrackTransactionCompletion,
} from '@ctr/db';
import { RegistryRuntime } from '@ctr/model-registry';
import { ProviderError } from '@ctr/core';
import type {
  ProviderAdapter,
  ProviderCallOptions,
  ProviderRequest,
  ProviderResponse,
  ProviderStreamRequest,
} from '@ctr/core';
import { vi } from 'vitest';

export const probeTenant = randomUUID();
export const probeModelId = randomUUID();
export const probeConnectionId = randomUUID();
export const probeSecret = 'synthetic-credential-marker';
export const probeEndpoint = 'https://synthetic-endpoint-marker.invalid';
export const providerErrorMarker = 'synthetic-provider-error-marker';

export function connectionProbeRuntime() {
  const events: string[] = [];
  const invoke = vi.fn(
    async <T = never>(
      request: ProviderRequest<T>,
      options?: ProviderCallOptions,
    ): Promise<ProviderResponse<T>> => {
      if (options?.signal?.aborted)
        throw new ProviderError({ provider: 'mock', kind: 'cancelled' });
      if (request.structuredOutput?.name === '')
        throw new ProviderError({ provider: 'mock', kind: 'invalid_request' });
      events.push('adapter');
      return {
        provider: 'mock',
        model: request.model,
        text: '{"verdict":"ok"}',
        output: { verdict: 'ok' } as T,
        finishReason: 'stop',
        usage: { inputTokens: 3, outputTokens: 2 },
      };
    },
  );
  const stream = vi.fn(async function* (_request: ProviderStreamRequest) {
    yield { type: 'text_delta' as const, text: '{"verdict":"ok"}' };
    yield {
      type: 'completed' as const,
      finishReason: 'stop' as const,
      usage: { inputTokens: 3, outputTokens: 2 },
    };
  });
  const localAdapter: ProviderAdapter = {
    provider: 'mock',
    capabilities: { streaming: true, structuredOutput: true },
    invoke: async <T = never>(request: ProviderRequest<T>, options?: ProviderCallOptions) =>
      (await invoke(request, options)) as ProviderResponse<T>,
    stream,
  };
  let selection: RegistrySelection = {
    connection: {
      id: probeConnectionId,
      version: 1,
      providerId: 'mock',
      endpointOrigin: probeEndpoint,
      vaultReference: 'vault://synthetic/reference',
      providerFingerprint: `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`,
      enabled: true,
      revoked: false,
    },
    model: {
      id: probeModelId,
      version: 7,
      connectionId: probeConnectionId,
      connectionVersion: 1,
      modelAlias: 'synthetic-model-revision-7',
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 2048,
      maxOutputTokens: 128,
      promptCompatibility: 'plain-text/v1',
      enabled: true,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    },
    activationReview: null,
  };
  const getSelection = vi.fn(async (_tenant: string, _reference: RegistryModelReference) =>
    structuredClone(selection),
  );
  const recordProbe = vi.fn(
    async (
      _tenant: string,
      input: RegistryProbeInput,
      _signal?: AbortSignal,
      _track?: TrackTransactionCompletion,
    ) => {
      events.push('receipt');
      if (input.outcome === 'passed') return;
    },
  );
  const unavailable = async (): Promise<never> => {
    throw new Error('Unexpected registry operation');
  };
  const store: ModelRegistryStore = {
    getSelection,
    recordProbe,
    recordHealth: unavailable,
    listProbes: unavailable,
    registerConnection: unavailable,
    registerModel: unavailable,
    setConnectionEnabled: unavailable,
    revokeConnection: unavailable,
    setModelEnabled: unavailable,
  };
  const createAdapter = vi.fn(async () => localAdapter);
  const runtime = new RegistryRuntime({
    store,
    providers: [
      {
        providerId: 'mock',
        endpointOrigin: probeEndpoint,
        requiresCredential: true,
        createAdapter,
      },
    ],
    resolveCredential: vi.fn(async () => probeSecret),
  });
  return {
    runtime,
    events,
    adapter: { invoke, stream },
    createAdapter,
    store: { getSelection, recordProbe },
    select: (next: RegistrySelection) => {
      selection = next;
    },
  };
}
