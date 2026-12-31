import { describe, expect, it } from 'vitest';
import { tierInventoryKey, type TierReadbackSnapshot } from '../src/tier-readback.js';
import { diagnosePinnedTierCapabilities } from '../src/tier-validation-diagnostics.js';
import type {
  PinnedTierCapabilitiesInput,
  TrustedPinnedTierAlias,
} from '../src/pinned-tier-capabilities.js';

const fingerprint = `sha256:${'a'.repeat(64)}`;

function setup(): PinnedTierCapabilitiesInput {
  const readback: TierReadbackSnapshot = {
    tenant: 'offline',
    tiers: [
      {
        tier: 'deep',
        mappingId: 'deep-map',
        mappingVersion: 1,
        poolId: 'deep-pool',
        poolVersion: 1,
        members: [
          {
            modelId: 'primary',
            modelVersion: 2,
            modelIdentity: 'primary-id',
            providerFingerprint: fingerprint,
          },
          {
            modelId: 'fallback',
            modelVersion: 7,
            modelIdentity: 'fallback-id',
            providerFingerprint: fingerprint,
          },
        ],
      },
    ],
  };
  const alias = (
    modelId: string,
    modelVersion: number,
    modelIdentity: string,
  ): TrustedPinnedTierAlias => ({
    alias: `${modelId}-alias`,
    modelIdentity,
    providerFingerprint: fingerprint,
    capabilities: { streaming: true, structuredOutput: true },
  });
  return {
    readback,
    aliases: new Map([
      [tierInventoryKey('primary', 2), alias('primary', 2, 'primary-id')],
      [tierInventoryKey('fallback', 7), alias('fallback', 7, 'fallback-id')],
    ]),
    requirements: [{ tier: 'deep', capabilities: ['streaming'] }],
    vendorPairs: [],
  };
}

describe('diagnostic evidence binding', () => {
  it('binds changing alias lookups to one owned map and preserves member order', () => {
    const input = setup();
    const values = [...input.aliases.values()];
    let gets = 0;
    const aliases = new Map(input.aliases);
    aliases.get = ((_key: string) => (gets++ === 0 ? values[0] : undefined)) as typeof aliases.get;
    const result = diagnosePinnedTierCapabilities({ ...input, aliases });
    expect(gets).toBe(0);
    expect(result).toEqual({ valid: true, diagnostics: [] });
  });

  it('reports a missing fallback while retaining evidence for a valid primary', () => {
    const input = setup();
    const aliases = new Map(input.aliases);
    aliases.delete(tierInventoryKey('fallback', 7));
    const result = diagnosePinnedTierCapabilities({ ...input, aliases });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'missing-alias', modelId: 'fallback', fallbackIndex: 1 }),
    ]);
  });

  it('deduplicates repeated capabilities when explaining a missing capability', () => {
    const input = setup();
    const aliases = new Map(input.aliases);
    aliases.set(tierInventoryKey('primary', 2), {
      ...aliases.get(tierInventoryKey('primary', 2))!,
      capabilities: { streaming: false, structuredOutput: true },
    });
    const result = diagnosePinnedTierCapabilities({
      ...input,
      aliases,
      requirements: [{ tier: 'deep', capabilities: ['streaming', 'streaming'] }],
    });
    expect(result.valid).toBe(false);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing-capability',
        modelId: 'primary',
        capability: 'streaming',
      }),
    ]);
  });

  it('does not invent alias gaps when vendor independence rejects otherwise valid evidence', () => {
    const input = setup();
    const result = diagnosePinnedTierCapabilities({
      ...input,
      vendorPairs: [{ first: 'deep', second: 'deep' }],
    });
    expect(result).toEqual({ valid: false, diagnostics: [], validationError: 'validation-failed' });
  });

  it('never returns gaps alongside valid evidence and rejects unexpected readback fields opaquely', () => {
    const input = setup();
    expect(diagnosePinnedTierCapabilities(input)).toEqual({ valid: true, diagnostics: [] });
    const malformed = {
      ...input,
      readback: { ...input.readback, unexpected: 'secret exception text' },
    } as unknown as PinnedTierCapabilitiesInput;
    const result = diagnosePinnedTierCapabilities(malformed);
    expect(result).toEqual({ valid: false, diagnostics: [], validationError: 'validation-failed' });
    expect(JSON.stringify(result)).not.toContain('secret exception text');
  });
});
