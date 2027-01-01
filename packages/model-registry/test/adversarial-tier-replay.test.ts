import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runAdversarialWorkflowSmoke } from '@ctr/review';
import type { IndependentVendorPair } from '../src/independence.js';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierMappingReadStore,
  type TierMappingReference,
  type TierReadbackInput,
  type TierReadbackMember,
  type TierReadbackStoreMapping,
  type TrustedTierModel,
} from '../src/tier-readback.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-adversarial-v1.json', import.meta.url),
    'utf8',
  ),
);
const digest = '98910e38354042ff93dab00ca06aad02e99a58cba944490a97ae505850a7d4c7';
const headSha = 'a'.repeat(40);
const pin = { key: 'fixture-adversarial', version: 1, contentDigest: digest };
const fixture = { headSha, change: 'synthetic adversarial tier replay change' };
const trace = ['start', 'primary', 'challenger', 'arbiter', 'end'];

type Role = 'primary' | 'challenger' | 'arbiter';
type SmokeHandlers = Parameters<typeof runAdversarialWorkflowSmoke>[1];
type SmokeResult = Awaited<ReturnType<typeof runAdversarialWorkflowSmoke>>;

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;
const vendorC = `sha256:${'c'.repeat(64)}`;
const vendorD = `sha256:${'d'.repeat(64)}`;
const vendorE = `sha256:${'e'.repeat(64)}`;
const vendorF = `sha256:${'f'.repeat(64)}`;

const explicitVendorPairs: readonly IndependentVendorPair[] = [
  { first: 'primary', second: 'challenger' },
  { first: 'primary', second: 'arbiter' },
  { first: 'challenger', second: 'arbiter' },
];

const rolePins: Record<Role, { modelId: string; modelVersion: number }> = {
  primary: { modelId: 'primary-route-a', modelVersion: 2 },
  challenger: { modelId: 'challenger-route-b', modelVersion: 3 },
  arbiter: { modelId: 'arbiter-route-c', modelVersion: 4 },
};

function setupFixture() {
  const mappings: TierMappingReference[] = [
    { id: 'map-primary', version: 1, tier: 'primary', poolId: 'pool-primary', poolVersion: 11 },
    {
      id: 'map-challenger',
      version: 2,
      tier: 'challenger',
      poolId: 'pool-challenger',
      poolVersion: 12,
    },
    { id: 'map-arbiter', version: 3, tier: 'arbiter', poolId: 'pool-arbiter', poolVersion: 13 },
  ];

  const storedMappings: TierReadbackStoreMapping[] = [
    {
      id: 'map-primary',
      version: 1,
      tierKey: 'primary',
      poolId: 'pool-primary',
      poolVersion: 11,
      members: [
        { modelId: 'primary-route-a', modelVersion: 2 },
        { modelId: 'primary-fallback-d', modelVersion: 1 },
      ],
    },
    {
      id: 'map-challenger',
      version: 2,
      tierKey: 'challenger',
      poolId: 'pool-challenger',
      poolVersion: 12,
      members: [
        { modelId: 'challenger-route-b', modelVersion: 3 },
        { modelId: 'challenger-fallback-e', modelVersion: 1 },
      ],
    },
    {
      id: 'map-arbiter',
      version: 3,
      tierKey: 'arbiter',
      poolId: 'pool-arbiter',
      poolVersion: 13,
      members: [
        { modelId: 'arbiter-route-c', modelVersion: 4 },
        { modelId: 'arbiter-fallback-f', modelVersion: 1 },
      ],
    },
  ];

  const inventory = new Map<string, TrustedTierModel>([
    [
      tierInventoryKey('primary-route-a', 2),
      { modelIdentity: 'canonical-primary-a', providerFingerprint: vendorA },
    ],
    [
      tierInventoryKey('primary-fallback-d', 1),
      { modelIdentity: 'canonical-primary-fallback', providerFingerprint: vendorD },
    ],
    [
      tierInventoryKey('challenger-route-b', 3),
      { modelIdentity: 'canonical-challenger-b', providerFingerprint: vendorB },
    ],
    [
      tierInventoryKey('challenger-fallback-e', 1),
      { modelIdentity: 'canonical-challenger-fallback', providerFingerprint: vendorE },
    ],
    [
      tierInventoryKey('arbiter-route-c', 4),
      { modelIdentity: 'canonical-arbiter-c', providerFingerprint: vendorC },
    ],
    [
      tierInventoryKey('arbiter-fallback-f', 1),
      { modelIdentity: 'canonical-arbiter-fallback', providerFingerprint: vendorF },
    ],
  ]);

  const input: TierReadbackInput = {
    tenant: 'synthetic-adversarial-tenant',
    mappings,
    inventory,
    vendorPairs: explicitVendorPairs,
  };

  const getTierMapping = vi.fn<TierMappingReadStore['getTierMapping']>(
    async (_tenant, ref) =>
      storedMappings.find((mapping) => mapping.id === ref.id && mapping.version === ref.version) ??
      null,
  );

  return { input, storedMappings, inventory, getTierMapping };
}

function selectPinnedMembers(
  snapshot: Awaited<ReturnType<typeof validateTierReadback>>,
): Record<Role, TierReadbackMember> {
  const pick = (role: Role): TierReadbackMember => {
    const tier = snapshot.tiers.find((entry) => entry.tier === role);
    const target = rolePins[role];
    const member = tier?.members.find(
      (entry) => entry.modelId === target.modelId && entry.modelVersion === target.modelVersion,
    );
    if (!member) {
      throw new Error(`Pinned fixture member missing for role: ${role}`);
    }
    return member;
  };
  return {
    primary: pick('primary'),
    challenger: pick('challenger'),
    arbiter: pick('arbiter'),
  };
}

function createTrackingHandlers(selected: Record<Role, TierReadbackMember>) {
  const executedRoles: Role[] = [];
  const finding = {
    id: 'rounding-adversarial',
    headSha,
    agentId: `primary:${selected.primary.modelIdentity}`,
    severity: 'blocker' as const,
    evidenceLevel: 'test_reproduced' as const,
    status: 'open' as const,
  };

  const handlers: SmokeHandlers = {
    primary: vi.fn(async () => {
      executedRoles.push('primary');
      return {
        agentId: `primary:${selected.primary.modelIdentity}`,
        vendor: selected.primary.providerFingerprint,
        finding,
      };
    }),
    challenger: vi.fn(async () => {
      executedRoles.push('challenger');
      return {
        agentId: `challenger:${selected.challenger.modelIdentity}`,
        findingId: finding.id,
        vote: 'disagree' as const,
      };
    }),
    arbiter: vi.fn(async () => {
      executedRoles.push('arbiter');
      return {
        findingId: finding.id,
        headSha,
        agentId: `arbiter:${selected.arbiter.modelIdentity}`,
        vendor: selected.arbiter.providerFingerprint,
        tier: 'verifier',
        verdict: 'confirmed' as const,
        evidenceLevel: 'test_reproduced' as const,
        evidenceRef: 'fixture:rounding-adversarial',
      };
    }),
  };

  return { handlers, executedRoles };
}

async function runWithValidatedReadback(
  f: ReturnType<typeof setupFixture>,
  afterReadback?: () => void,
): Promise<{
  result: SmokeResult;
  executedRoles: Role[];
  handlers: SmokeHandlers;
  selected: Record<Role, TierReadbackMember>;
}> {
  const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
  afterReadback?.();
  const selected = selectPinnedMembers(snapshot);
  const tracking = createTrackingHandlers(selected);
  const result = await runAdversarialWorkflowSmoke({ document, pin, fixture }, tracking.handlers);
  return {
    result,
    executedRoles: tracking.executedRoles,
    handlers: tracking.handlers,
    selected,
  };
}

describe('adversarial tier replay', () => {
  it('validates three independently pinned roles via versioned readback and runs primary, challenger and arbiter', async () => {
    const f = setupFixture();
    const { result, executedRoles, handlers, selected } = await runWithValidatedReadback(f, () => {
      // Mutate the backing store and inventory after readback to confirm snapshot detachment.
      (f.storedMappings[0]!.members as { modelId: string; modelVersion: number }[])[0] = {
        modelId: 'mutated-after-readback',
        modelVersion: 99,
      };
      f.inventory.clear();
    });

    expect(f.getTierMapping).toHaveBeenCalledTimes(3);
    expect(f.getTierMapping).toHaveBeenNthCalledWith(1, 'synthetic-adversarial-tenant', {
      id: 'map-primary',
      version: 1,
    });
    expect(f.getTierMapping).toHaveBeenNthCalledWith(2, 'synthetic-adversarial-tenant', {
      id: 'map-challenger',
      version: 2,
    });
    expect(f.getTierMapping).toHaveBeenNthCalledWith(3, 'synthetic-adversarial-tenant', {
      id: 'map-arbiter',
      version: 3,
    });
    expect(selected.primary.modelIdentity).toBe('canonical-primary-a');
    expect(selected.challenger.modelIdentity).toBe('canonical-challenger-b');
    expect(selected.arbiter.modelIdentity).toBe('canonical-arbiter-c');
    expect(executedRoles).toEqual(['primary', 'challenger', 'arbiter']);
    expect(handlers.primary).toHaveBeenCalledTimes(1);
    expect(handlers.challenger).toHaveBeenCalledTimes(1);
    expect(handlers.arbiter).toHaveBeenCalledTimes(1);
    expect(result.trace.map((entry) => entry.nodeId)).toEqual(trace);
    expect(result.trace.every((entry) => entry.status === 'succeeded')).toBe(true);
    expect(result).toMatchObject({
      status: 'complete',
      primary: {
        agentId: 'primary:canonical-primary-a',
        vendor: vendorA,
      },
      challenger: {
        agentId: 'challenger:canonical-challenger-b',
        vote: 'disagree',
      },
      outcome: {
        outcome: 'veto',
        dissentingAgentIds: ['challenger:canonical-challenger-b'],
      },
    });
    expect(result).not.toHaveProperty('publication');
  });

  it('rejects a challenger alias of the primary under a different route without invoking any reviewer', async () => {
    const f = setupFixture();
    // Different modelId, modelVersion and providerFingerprint (different route), same canonical identity as primary.
    f.inventory.set(tierInventoryKey('challenger-route-b', 3), {
      modelIdentity: 'canonical-primary-a',
      providerFingerprint: vendorB,
    });

    const executedRoles: Role[] = [];
    const handlers: SmokeHandlers = {
      primary: vi.fn(async () => {
        executedRoles.push('primary');
        return undefined;
      }),
      challenger: vi.fn(async () => {
        executedRoles.push('challenger');
        return undefined;
      }),
      arbiter: vi.fn(async () => {
        executedRoles.push('arbiter');
        return undefined;
      }),
    };

    let outcome: SmokeResult | undefined;
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then(async () => {
        outcome = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);
      }),
    ).rejects.toThrow('Invalid independent tier pools');

    expect(executedRoles).toEqual([]);
    expect(handlers.primary).not.toHaveBeenCalled();
    expect(handlers.challenger).not.toHaveBeenCalled();
    expect(handlers.arbiter).not.toHaveBeenCalled();
    expect(outcome).toBeUndefined();
  });

  it.each([
    ['primary and challenger', 'challenger-route-b', 3, vendorA],
    ['primary and arbiter', 'arbiter-route-c', 4, vendorA],
    ['challenger and arbiter', 'arbiter-route-c', 4, vendorB],
  ] as const)(
    'rejects the same provider fingerprint for %s without invoking any reviewer or arbitrating',
    async (_pair, modelId, modelVersion, sharedFingerprint) => {
      const f = setupFixture();
      const existing = f.inventory.get(tierInventoryKey(modelId, modelVersion))!;
      f.inventory.set(tierInventoryKey(modelId, modelVersion), {
        ...existing,
        providerFingerprint: sharedFingerprint,
      });

      const executedRoles: Role[] = [];
      const handlers: SmokeHandlers = {
        primary: vi.fn(async () => {
          executedRoles.push('primary');
          return undefined;
        }),
        challenger: vi.fn(async () => {
          executedRoles.push('challenger');
          return undefined;
        }),
        arbiter: vi.fn(async () => {
          executedRoles.push('arbiter');
          return undefined;
        }),
      };

      let outcome: SmokeResult | undefined;
      await expect(
        validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then(async () => {
          outcome = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);
        }),
      ).rejects.toThrow('Invalid independent tier pools');

      expect(executedRoles).toEqual([]);
      expect(handlers.primary).not.toHaveBeenCalled();
      expect(handlers.challenger).not.toHaveBeenCalled();
      expect(handlers.arbiter).not.toHaveBeenCalled();
      expect(outcome).toBeUndefined();
    },
  );

  it('rejects a missing pinned member from inventory without invoking any reviewer or arbitrating', async () => {
    const f = setupFixture();
    f.inventory.delete(tierInventoryKey('challenger-route-b', 3));

    const executedRoles: Role[] = [];
    const handlers: SmokeHandlers = {
      primary: vi.fn(async () => {
        executedRoles.push('primary');
        return undefined;
      }),
      challenger: vi.fn(async () => {
        executedRoles.push('challenger');
        return undefined;
      }),
      arbiter: vi.fn(async () => {
        executedRoles.push('arbiter');
        return undefined;
      }),
    };

    let outcome: SmokeResult | undefined;
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then(async () => {
        outcome = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);
      }),
    ).rejects.toThrow('Invalid tier mapping readback');

    expect(executedRoles).toEqual([]);
    expect(handlers.primary).not.toHaveBeenCalled();
    expect(handlers.challenger).not.toHaveBeenCalled();
    expect(handlers.arbiter).not.toHaveBeenCalled();
    expect(outcome).toBeUndefined();
  });

  it('rejects a missing mapping pin in the local store without invoking any reviewer or arbitrating', async () => {
    const f = setupFixture();
    f.storedMappings.pop();

    const executedRoles: Role[] = [];
    const handlers: SmokeHandlers = {
      primary: vi.fn(async () => {
        executedRoles.push('primary');
        return undefined;
      }),
      challenger: vi.fn(async () => {
        executedRoles.push('challenger');
        return undefined;
      }),
      arbiter: vi.fn(async () => {
        executedRoles.push('arbiter');
        return undefined;
      }),
    };

    let outcome: SmokeResult | undefined;
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then(async () => {
        outcome = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);
      }),
    ).rejects.toThrow('Invalid tier mapping readback');

    expect(executedRoles).toEqual([]);
    expect(handlers.primary).not.toHaveBeenCalled();
    expect(handlers.challenger).not.toHaveBeenCalled();
    expect(handlers.arbiter).not.toHaveBeenCalled();
    expect(outcome).toBeUndefined();
  });

  it.each([
    [
      'fallback sharing primary provider fingerprint',
      'challenger-fallback-e',
      1,
      { modelIdentity: 'canonical-challenger-fallback', providerFingerprint: vendorA },
      'Invalid independent tier pools',
    ],
    [
      'fallback aliasing primary canonical model identity',
      'arbiter-fallback-f',
      1,
      { modelIdentity: 'canonical-primary-a', providerFingerprint: vendorF },
      'Invalid independent tier pools',
    ],
    [
      'fallback absent from trusted inventory',
      'primary-fallback-d',
      1,
      null,
      'Invalid tier mapping readback',
    ],
  ] as const)(
    'rejects an invalid fallback candidate (%s) before invoking any reviewer',
    async (_label, modelId, modelVersion, replacement, expectedError) => {
      const f = setupFixture();
      const key = tierInventoryKey(modelId, modelVersion);
      if (replacement === null) {
        f.inventory.delete(key);
      } else {
        f.inventory.set(key, replacement);
      }

      const executedRoles: Role[] = [];
      const handlers: SmokeHandlers = {
        primary: vi.fn(async () => {
          executedRoles.push('primary');
          return undefined;
        }),
        challenger: vi.fn(async () => {
          executedRoles.push('challenger');
          return undefined;
        }),
        arbiter: vi.fn(async () => {
          executedRoles.push('arbiter');
          return undefined;
        }),
      };

      let outcome: SmokeResult | undefined;
      await expect(
        validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then(async () => {
          outcome = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);
        }),
      ).rejects.toThrow(expectedError);

      expect(executedRoles).toEqual([]);
      expect(handlers.primary).not.toHaveBeenCalled();
      expect(handlers.challenger).not.toHaveBeenCalled();
      expect(handlers.arbiter).not.toHaveBeenCalled();
      expect(outcome).toBeUndefined();
    },
  );

  it('rejects a pool version mismatch during readback without invoking any reviewer or arbitrating', async () => {
    const f = setupFixture();
    f.storedMappings[2] = { ...f.storedMappings[2]!, poolVersion: 99 };

    const executedRoles: Role[] = [];
    const handlers: SmokeHandlers = {
      primary: vi.fn(async () => {
        executedRoles.push('primary');
        return undefined;
      }),
      challenger: vi.fn(async () => {
        executedRoles.push('challenger');
        return undefined;
      }),
      arbiter: vi.fn(async () => {
        executedRoles.push('arbiter');
        return undefined;
      }),
    };

    let outcome: SmokeResult | undefined;
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then(async () => {
        outcome = await runAdversarialWorkflowSmoke({ document, pin, fixture }, handlers);
      }),
    ).rejects.toThrow('Invalid tier mapping readback');

    expect(executedRoles).toEqual([]);
    expect(handlers.primary).not.toHaveBeenCalled();
    expect(handlers.challenger).not.toHaveBeenCalled();
    expect(handlers.arbiter).not.toHaveBeenCalled();
    expect(outcome).toBeUndefined();
  });
});
