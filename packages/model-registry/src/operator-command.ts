import { createHash } from 'node:crypto';
import type {
  ModelRegistryStore,
  RegistryConnectionInput,
  RegistryModelInput,
  RegistryModelReference,
  RegistryVersionState,
} from '@ctr/db';
import { MockProviderAdapter } from '@ctr/review';
import { RegistryRuntime, RegistryRuntimeError, type RegistryInvocation } from './runtime.js';

export function createMockRegistryRuntime(store: ModelRegistryStore): RegistryRuntime {
  return new RegistryRuntime({
    store,
    providers: [
      {
        providerId: 'mock',
        endpointOrigin: 'mock://local',
        requiresCredential: false,
        createAdapter: async () =>
          new MockProviderAdapter({
            respond: () => ({
              outcome: 'success',
              text: 'mock registry response; no live inference',
              usage: { inputTokens: 1, outputTokens: 1 },
            }),
          }),
      },
    ],
    resolveCredential: async () => {
      throw new RegistryRuntimeError('credentials_unavailable');
    },
  });
}

/** Privileged operator only. Caller identity is deliberately not taken from input. */
export async function runRegistryOperator(
  store: ModelRegistryStore,
  command: string,
  tenantId: string,
  input: unknown,
  signal?: AbortSignal,
  managedRuntime?: RegistryRuntime,
): Promise<unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new RegistryRuntimeError('invalid_request');
  switch (command) {
    case 'connection':
      return store.registerConnection(tenantId, input as RegistryConnectionInput, signal);
    case 'model':
      return store.registerModel(tenantId, input as RegistryModelInput, signal);
    case 'enable-connection':
      await store.setConnectionEnabled(tenantId, input as RegistryVersionState, signal);
      return { updated: true };
    case 'enable-model':
      await store.setModelEnabled(tenantId, input as RegistryVersionState, signal);
      return { updated: true };
    case 'revoke':
      await store.revokeConnection(tenantId, input as { id: string; version: number }, signal);
      return { revoked: true };
    case 'read':
      return (await store.getSelection(tenantId, input as RegistryModelReference, signal)) ?? null;
    case 'probe': {
      const reference = input as RegistryModelReference;
      if (managedRuntime !== undefined) {
        const receipt = await managedRuntime.probe(tenantId, reference, signal);
        return { mode: 'managed', provider: receipt.provider, receipt };
      }
      const selection = await store.getSelection(tenantId, reference, signal);
      if (signal?.aborted) throw new RegistryRuntimeError('cancelled');
      if (
        !selection ||
        !selection.connection.enabled ||
        !selection.model.enabled ||
        selection.connection.revoked
      )
        throw new RegistryRuntimeError('disabled');
      const expected = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:mock').digest('hex')}`;
      if (
        selection.connection.providerId !== 'mock' ||
        selection.connection.endpointOrigin !== 'mock://local' ||
        selection.connection.providerFingerprint !== expected
      )
        throw new RegistryRuntimeError('unsupported');
      const adapter = new MockProviderAdapter({
        respond: () => ({
          outcome: 'success',
          text: 'probe-ok',
          usage: { inputTokens: 1, outputTokens: 1 },
        }),
      });
      await adapter.invoke(
        {
          model: selection.model.modelAlias,
          messages: [{ role: 'user', content: 'local registry probe' }],
        },
        signal === undefined ? undefined : { signal },
      );
      if (signal?.aborted) throw new RegistryRuntimeError('cancelled');
      const checkedAt = new Date();
      await store.recordHealth(
        tenantId,
        {
          ...reference,
          status: 'healthy',
          checkedAt: checkedAt.toISOString(),
          validUntil: new Date(checkedAt.getTime() + 300_000).toISOString(),
        },
        signal,
      );
      return {
        mode: 'mock',
        liveProvider: false,
        health: 'healthy',
        modelId: reference.modelId,
        modelVersion: reference.modelVersion,
      };
    }
    case 'invoke': {
      const record = input as Record<string, unknown>;
      if (
        Object.keys(record).sort().join(',') !== 'reference,request' ||
        !record['reference'] ||
        typeof record['reference'] !== 'object' ||
        !record['request'] ||
        typeof record['request'] !== 'object'
      )
        throw new RegistryRuntimeError('invalid_request');
      const response = await (managedRuntime ?? createMockRegistryRuntime(store)).invoke(
        tenantId,
        record['reference'] as RegistryModelReference,
        record['request'] as RegistryInvocation,
        signal,
      );
      return managedRuntime === undefined
        ? { mode: 'mock', liveProvider: false, response }
        : { mode: 'managed', provider: response.provider, response };
    }
    default:
      throw new RegistryRuntimeError('invalid_request');
  }
}
