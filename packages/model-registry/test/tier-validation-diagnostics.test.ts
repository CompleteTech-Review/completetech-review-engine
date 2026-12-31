import { describe, expect, it } from 'vitest';
import { tierInventoryKey, type TierReadbackSnapshot } from '../src/tier-readback.js';
import { diagnosePinnedTierCapabilities } from '../src/tier-validation-diagnostics.js';
import type {
  PinnedTierCapabilitiesInput,
  TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';

const vendorA = `sha256:${'a'.repeat(64)}`;
const vendorB = `sha256:${'b'.repeat(64)}`;

function setup(): PinnedTierCapabilitiesInput {
  const members = [
    {
      modelId: 'shared',
      modelVersion: 2,
      modelIdentity: 'shared-id',
      providerFingerprint: vendorA,
    },
    {
      modelId: 'fallback',
      modelVersion: 7,
      modelIdentity: 'fallback-id',
      providerFingerprint: vendorA,
    },
    { modelId: 'other', modelVersion: 1, modelIdentity: 'other-id', providerFingerprint: vendorB },
  ];
  const readback: TierReadbackSnapshot = {
    tenant: 'offline',
    tiers: [
      {
        tier: 'deep',
        mappingId: 'deep-map',
        mappingVersion: 1,
        poolId: 'deep-pool',
        poolVersion: 1,
        members: members.slice(0, 2),
      },
      {
        tier: 'review',
        mappingId: 'review-map',
        mappingVersion: 1,
        poolId: 'review-pool',
        poolVersion: 1,
        members: [members[0]!, members[2]!],
      },
    ],
  };
  const aliases = new Map<string, TrustedPinnedTierAlias>(
    members.map((member) => [
      tierInventoryKey(member.modelId, member.modelVersion),
      {
        alias: `${member.modelId}-alias`,
        modelIdentity: member.modelIdentity,
        providerFingerprint: member.providerFingerprint,
        capabilities: { streaming: true, structuredOutput: true },
      },
    ]),
  );
  return {
    readback,
    aliases,
    requirements: [
      { tier: 'deep', capabilities: ['streaming'] },
      { tier: 'review', capabilities: ['structuredOutput'] },
    ],
    vendorPairs: [{ first: 'deep', second: 'review' }],
  };
}

describe('diagnosePinnedTierCapabilities', () => {
  it('lists simultaneous missing aliases and capabilities for primaries and fallbacks', () => {
    const input = setup();
    const aliases = new Map(input.aliases);
    aliases.delete(tierInventoryKey('fallback', 7));
    aliases.set(tierInventoryKey('shared', 2), {
      ...aliases.get(tierInventoryKey('shared', 2))!,
      capabilities: { streaming: false, structuredOutput: false },
    });
    aliases.set(tierInventoryKey('other', 1), {
      ...aliases.get(tierInventoryKey('other', 1))!,
      capabilities: { streaming: true, structuredOutput: false },
    });
    const result = diagnosePinnedTierCapabilities({ ...input, aliases });
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'missing-capability',
          tier: 'deep',
          position: 'primary',
          modelId: 'shared',
          capability: 'streaming',
        }),
        expect.objectContaining({
          code: 'missing-alias',
          tier: 'deep',
          position: 'fallback',
          fallbackIndex: 1,
          modelId: 'fallback',
          tierInventoryKey: tierInventoryKey('fallback', 7),
        }),
        expect.objectContaining({
          code: 'missing-capability',
          tier: 'review',
          position: 'primary',
          modelId: 'shared',
          capability: 'structuredOutput',
        }),
        expect.objectContaining({
          code: 'missing-capability',
          tier: 'review',
          position: 'fallback',
          modelId: 'other',
          capability: 'structuredOutput',
        }),
      ]),
    );
    expect(result.validationError).toBe('validation-failed');
  });

  it('uses each tier requirement for a shared exact alias and accepts a corrected snapshot', () => {
    const input = { ...setup(), vendorPairs: [] };
    const aliases = new Map(input.aliases);
    aliases.set(tierInventoryKey('shared', 2), {
      ...aliases.get(tierInventoryKey('shared', 2))!,
      capabilities: { streaming: true, structuredOutput: false },
    });
    const result = diagnosePinnedTierCapabilities({ ...input, aliases });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        tier: 'review',
        modelId: 'shared',
        capability: 'structuredOutput',
      }),
    ]);
    expect(result.valid).toBe(false);

    const correctedReadback: TierReadbackSnapshot = {
      ...input.readback,
      tiers: [
        input.readback.tiers[0]!,
        { ...input.readback.tiers[1]!, members: [input.readback.tiers[1]!.members[1]!] },
      ],
    };
    const corrected = diagnosePinnedTierCapabilities({
      ...input,
      readback: correctedReadback,
      vendorPairs: [{ first: 'deep', second: 'review' }],
    });
    expect(corrected).toEqual({ valid: true, diagnostics: [] });
  });

  it('keeps identity, independence, and malformed input failures explicit without exposing exceptions', () => {
    const input = setup();
    const aliases = new Map(input.aliases);
    aliases.set(tierInventoryKey('shared', 2), {
      ...aliases.get(tierInventoryKey('shared', 2))!,
      modelIdentity: 'drifted',
    });
    const identityFailure = diagnosePinnedTierCapabilities({ ...input, aliases });
    expect(identityFailure.valid).toBe(false);
    expect(identityFailure.validationError).toBe('validation-failed');

    const independenceFailure = diagnosePinnedTierCapabilities({ ...input, vendorPairs: [] });
    expect(independenceFailure.valid).toBe(false);
    expect(independenceFailure.validationError).toBe('validation-failed');

    const malformed = diagnosePinnedTierCapabilities({
      ...input,
      requirements: null,
    } as unknown as PinnedTierCapabilitiesInput);
    expect(malformed.valid).toBe(false);
    expect(malformed.validationError).toBe('validation-failed');
    expect(JSON.stringify(malformed)).not.toMatch(/TypeError|stack|Invalid pinned/);
  });
});
