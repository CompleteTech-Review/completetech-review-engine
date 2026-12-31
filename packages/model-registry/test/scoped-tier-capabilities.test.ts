import { describe, expect, it, vi } from 'vitest';
import type {
  PinnedTierCapabilityRequirement,
  TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';
import { diagnoseScopedTierCapabilities } from '../src/scoped-tier-capabilities.js';
import { tierInventoryKey } from '../src/tier-readback.js';
import {
  tierScopeInventoryKey,
  tierScopeModelInventoryKey,
  type TierScopeReadbackInput,
  type TierReadbackStoreMapping,
} from '../src/tier-scope-readback.js';

const tenant = 'example';
const organization = { kind: 'organization', organizationId: 'org' } as const;
const repository = { kind: 'repository', organizationId: 'org', repositoryId: 'repo' } as const;
const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const inherited = {
  id: 'org-deep',
  version: 2,
  tier: 'deep',
  poolId: 'original',
  poolVersion: 8,
  sourceScope: organization,
};
const override = {
  id: 'repo-deep',
  version: 3,
  tier: 'deep',
  poolId: 'replacement',
  poolVersion: 9,
  sourceScope: repository,
};
const verifier = {
  id: 'org-verifier',
  version: 4,
  tier: 'verifier',
  poolId: 'checks',
  poolVersion: 12,
  sourceScope: organization,
};
const backup = tierInventoryKey('backup', 7);

function fixture() {
  const inventory = new Map<string, { modelIdentity: string; providerFingerprint: string }>();
  const aliases = new Map<string, TrustedPinnedTierAlias>();
  function member(modelId: string, modelVersion: number, providerFingerprint = vendorA) {
    const identity = { modelIdentity: `canonical-${modelId}`, providerFingerprint };
    inventory.set(tierScopeModelInventoryKey(modelId, modelVersion), identity);
    aliases.set(tierInventoryKey(modelId, modelVersion), {
      ...identity,
      alias: `${modelId}-v${modelVersion}`,
      capabilities: { streaming: true, structuredOutput: true },
    });
    return { modelId, modelVersion };
  }

  const fallbacks = [member('backup', 6), member('backup', 7)];
  const pins = [inherited, override, verifier];
  const rows: TierReadbackStoreMapping[] = pins.map(({ tier, sourceScope: _, ...pin }) => ({
    ...pin,
    tierKey: tier,
    members:
      tier === 'deep' ? [member(pin.poolId, 1), ...fallbacks] : [member('check', 1, vendorB)],
  }));
  const getTierMapping = vi.fn(async (owner: string, ref: { id: string; version: number }) =>
    owner === tenant
      ? (rows.find((row) => row.id === ref.id && row.version === ref.version) ?? null)
      : null,
  );
  const ownership = new Map(
    pins.map((pin) => [
      tierScopeInventoryKey(tenant, pin.id, pin.version),
      { tenant, scope: pin.sourceScope },
    ]),
  );
  const assignment = {
    tenant,
    organizationId: 'org',
    repositoryId: 'repo',
    groups: [
      { agentId: 'writer', mappings: [inherited, verifier] },
      { agentId: 'reader', mappings: [override, verifier] },
    ],
    ownership,
    inventory,
    vendorPairs: [{ first: 'deep', second: 'verifier' }],
  } satisfies TierScopeReadbackInput;
  const requirementsByAgent = new Map<string, PinnedTierCapabilityRequirement[]>([
    [
      'reader',
      [
        { tier: 'deep', capabilities: ['structuredOutput'] },
        { tier: 'verifier', capabilities: [] },
      ],
    ],
    [
      'writer',
      [
        { tier: 'verifier', capabilities: [] },
        { tier: 'deep', capabilities: ['streaming'] },
      ],
    ],
  ]);
  return { input: { assignment, aliases, requirementsByAgent }, store: { getTierMapping }, rows };
}

const rejected = { valid: false, validationError: 'validation-failed', diagnostics: [] };

describe('diagnoseScopedTierCapabilities', () => {
  it('keeps inherited and overridden pins, shared verifier and ordered revisions for separate agents', async () => {
    const { input, store, rows } = fixture();
    const result = await diagnoseScopedTierCapabilities(input, store);
    expect(result).toMatchObject({
      valid: true,
      diagnostics: [],
      readback: {
        tenant,
        organizationId: 'org',
        repositoryId: 'repo',
        groups: [
          { agentId: 'writer', mappings: [{ ...inherited, members: rows[0]!.members }, verifier] },
          { agentId: 'reader', mappings: [{ ...override, members: rows[1]!.members }, verifier] },
        ],
      },
    });
    expect(store.getTierMapping.mock.calls).toEqual(
      [inherited, verifier, override, verifier].map(({ id, version }) => [tenant, { id, version }]),
    );
  });

  it('reports every gap in assignment order using only that agent’s requirements', async () => {
    const { input, store } = fixture();
    input.aliases.delete(tierInventoryKey('original', 1));
    input.aliases.set(backup, {
      ...input.aliases.get(backup)!,
      capabilities: { streaming: true, structuredOutput: false },
    });
    expect(await diagnoseScopedTierCapabilities(input, store)).toEqual({
      ...rejected,
      diagnostics: [
        {
          code: 'missing-alias',
          agentId: 'writer',
          tier: 'deep',
          position: 'primary',
          sourceScope: organization,
          mappingId: 'org-deep',
          mappingVersion: 2,
          poolId: 'original',
          poolVersion: 8,
          modelId: 'original',
          modelVersion: 1,
          tierInventoryKey: tierInventoryKey('original', 1),
        },
        {
          code: 'missing-capability',
          agentId: 'reader',
          tier: 'deep',
          position: 'fallback',
          fallbackIndex: 2,
          capability: 'structuredOutput',
          sourceScope: repository,
          mappingId: 'repo-deep',
          mappingVersion: 3,
          poolId: 'replacement',
          poolVersion: 9,
          modelId: 'backup',
          modelVersion: 7,
          tierInventoryKey: backup,
        },
      ],
    });
  });

  it('does not substitute an available revision for a missing fallback alias', async () => {
    const { input, store } = fixture();
    input.aliases.delete(backup);
    const result = await diagnoseScopedTierCapabilities(input, store);
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toMatchObject(
      ['writer', 'reader'].map((agentId) => ({
        agentId,
        code: 'missing-alias',
        tier: 'deep',
        position: 'fallback',
        fallbackIndex: 2,
        modelId: 'backup',
        modelVersion: 7,
      })),
    );
  });

  it.each(['absent agent', 'unknown agent', 'absent tier', 'duplicate tier', 'unknown tier'])(
    'rejects %s in requirements before reading any pin',
    async (problem) => {
      const { input, store } = fixture();
      const requirements = input.requirementsByAgent.get('reader')!;
      if (problem === 'absent agent') input.requirementsByAgent.delete('reader');
      if (problem === 'unknown agent') input.requirementsByAgent.set('other', requirements);
      if (problem === 'absent tier') requirements.pop();
      if (problem === 'duplicate tier') requirements[1] = requirements[0]!;
      if (problem === 'unknown tier') requirements[1] = { tier: 'other', capabilities: [] };
      expect(await diagnoseScopedTierCapabilities(input, store)).toEqual(rejected);
      expect(store.getTierMapping).not.toHaveBeenCalled();
    },
  );

  it('checks even the last group’s ownership before the first read', async () => {
    const { input, store } = fixture();
    input.assignment.ownership.set(tierScopeInventoryKey(tenant, override.id, override.version), {
      tenant: 'elsewhere',
      scope: repository,
    });
    expect(await diagnoseScopedTierCapabilities(input, store)).toEqual(rejected);
    expect(store.getTierMapping).not.toHaveBeenCalled();
  });

  it.each([
    { modelIdentity: 'different' },
    { providerFingerprint: vendorB },
    { alias: 'backup-v6' },
  ])('rejects inconsistent alias data %o even without capability gaps', async (change) => {
    const { input, store } = fixture();
    const key = tierInventoryKey('replacement', 1);
    input.aliases.set(key, { ...input.aliases.get(key)!, ...change });
    expect(await diagnoseScopedTierCapabilities(input, store)).toEqual(rejected);
  });

  it.each([{ modelIdentity: 'canonical-check' }, { providerFingerprint: vendorB }])(
    'rejects a fallback that breaks voting independence with %o',
    async (change) => {
      const { input, store } = fixture();
      const { inventory } = input.assignment;
      inventory.set(backup, { ...inventory.get(backup)!, ...change });
      input.aliases.set(backup, { ...input.aliases.get(backup)!, ...change });
      expect(await diagnoseScopedTierCapabilities(input, store)).toEqual(rejected);
    },
  );

  it('rejects conflicting members for one pool revision across agents', async () => {
    const { input, store, rows } = fixture();
    const sharedPool = { poolId: inherited.poolId, poolVersion: inherited.poolVersion };
    input.assignment.groups[1]!.mappings[0] = { ...override, ...sharedPool };
    rows[1] = { ...rows[1]!, ...sharedPool };
    expect(await diagnoseScopedTierCapabilities(input, store)).toEqual(rejected);
  });

  it('rejects a second pool behind the same mapping revision', async () => {
    const { input, store, rows } = fixture();
    const changed = { poolVersion: verifier.poolVersion + 1 };
    input.assignment.groups[1]!.mappings[1] = { ...verifier, ...changed };
    store.getTierMapping
      .mockResolvedValueOnce(rows[0]!)
      .mockResolvedValueOnce(rows[2]!)
      .mockResolvedValueOnce(rows[1]!)
      .mockResolvedValueOnce({ ...rows[2]!, ...changed });
    expect(await diagnoseScopedTierCapabilities(input, store)).toEqual(rejected);
  });

  it('captures alias flags and per-agent requirements before asynchronous reads', async () => {
    const { input, store } = fixture();
    const flags = { streaming: true, structuredOutput: false };
    input.aliases.set(backup, { ...input.aliases.get(backup)!, capabilities: flags });
    const result = diagnoseScopedTierCapabilities(input, store);
    expect(store.getTierMapping).toHaveBeenCalledOnce();
    flags.structuredOutput = true;
    input.aliases.clear();
    input.requirementsByAgent.get('reader')!.length = 0;
    expect(await result).toMatchObject({
      valid: false,
      diagnostics: [{ agentId: 'reader', capability: 'structuredOutput', fallbackIndex: 2 }],
    });
  });

  it('returns no partial assignment or raw store errors after a later read fails', async () => {
    const { input, store, rows } = fixture();
    store.getTierMapping
      .mockResolvedValueOnce(rows[0]!)
      .mockRejectedValueOnce(new Error('internal'));
    expect(await diagnoseScopedTierCapabilities(input, store)).toEqual(rejected);
  });
});
