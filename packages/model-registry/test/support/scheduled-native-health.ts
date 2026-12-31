import { createHash } from 'node:crypto';
import type {
  ModelRegistryStore,
  RegistryModelReference,
  RegistryProbeInput,
  RegistrySelection,
} from '@ctr/db';
import { AnthropicProviderAdapter, getAnthropicTextModelProfile } from '@ctr/provider-runtime';
import { RegistryRuntime } from '../../src/runtime.js';

export const scheduledTenantId = '10000000-0000-4000-8000-000000000001';
export const scheduledReferences = [
  { modelId: '30000000-0000-4000-8000-000000000001', modelVersion: 1 },
  { modelId: '30000000-0000-4000-8000-000000000002', modelVersion: 2 },
] as const satisfies readonly RegistryModelReference[];
export const scheduledCredential = 'synthetic-scheduled-native-key';
const contract = { version: 'synthetic-scheduled-health/v1', sha256: `sha256:${'b'.repeat(64)}` };
const connectionId = '20000000-0000-4000-8000-000000000001';
const fingerprint = `sha256:${createHash('sha256').update('ctr-independent-provider/v1:anthropic').digest('hex')}`;
const alias = 'claude-sonnet-4-6';

export function createScheduledNativeHealthFixture() {
  const selections = new Map<string, RegistrySelection>();
  const records: { tenantId: string; input: RegistryProbeInput }[] = [];
  for (const reference of scheduledReferences) {
    selections.set(`${reference.modelId}:${reference.modelVersion}`, {
      connection: {
        id: connectionId,
        version: 1,
        providerId: 'anthropic',
        endpointOrigin: 'https://api.anthropic.com',
        vaultReference: 'vault://synthetic/scheduled-key',
        providerFingerprint: fingerprint,
        enabled: true,
        revoked: false,
      },
      model: {
        id: reference.modelId,
        version: reference.modelVersion,
        connectionId,
        connectionVersion: 1,
        modelAlias: alias,
        capabilities: { streaming: true, structuredOutput: true },
        contextWindow: 4096,
        maxOutputTokens: 128,
        promptCompatibility: 'plain-text/v1',
        enabled: true,
        health: { status: 'unknown', checkedAt: null, validUntil: null },
      },
      activationReview: {
        id: `40000000-0000-4000-8000-${reference.modelVersion.toString().padStart(12, '0')}`,
        tenantId: scheduledTenantId,
        connectionId,
        connectionVersion: 1,
        providerFingerprint: fingerprint,
        contractVersion: contract.version,
        contractSha256: contract.sha256,
        documentUrl: 'https://terms.invalid/synthetic-only',
        reviewedBy: 'synthetic-test-fixture',
        reviewedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        decision: 'approved',
        revokedAt: null,
      },
    });
  }
  const unused = async (): Promise<never> => {
    throw new Error('unexpected registry operation');
  };
  const store: ModelRegistryStore = {
    getSelection: async (_tenant, reference) => {
      const selected = selections.get(`${reference.modelId}:${reference.modelVersion}`);
      return selected && structuredClone(selected);
    },
    recordProbe: async (tenantId, input) => {
      records.push({ tenantId, input: structuredClone(input) });
      const key = `${input.modelId}:${input.modelVersion}`;
      const selected = selections.get(key);
      if (selected)
        selections.set(key, {
          ...selected,
          model: {
            ...selected.model,
            health: {
              status: input.outcome === 'passed' ? 'healthy' : 'unhealthy',
              checkedAt: input.checkedAt,
              validUntil: new Date(Date.parse(input.checkedAt) + 300_000).toISOString(),
            },
          },
        });
    },
    listProbes: unused,
    recordHealth: unused,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
  };
  const runtime = new RegistryRuntime({
    store,
    providers: [
      {
        providerId: 'anthropic',
        endpointOrigin: 'https://api.anthropic.com',
        requiresCredential: true,
        activationContract: contract,
        modelProfile: getAnthropicTextModelProfile,
        createAdapter: async (_connection, credential, _signal, context) => {
          if (credential !== scheduledCredential) throw new Error('synthetic credential mismatch');
          return new AnthropicProviderAdapter({ apiKey: credential, authorize: context.authorize });
        },
      },
    ],
    resolveCredential: async () => scheduledCredential,
    timeoutMs: 5000,
  });
  return { runtime, records, selections };
}

export function scheduledHealth(
  fixture: ReturnType<typeof createScheduledNativeHealthFixture>,
  reference: RegistryModelReference,
) {
  const selected = fixture.selections.get(`${reference.modelId}:${reference.modelVersion}`);
  if (!selected) throw new Error('missing synthetic model selection');
  return selected.model.health;
}
