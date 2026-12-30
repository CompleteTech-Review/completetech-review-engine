import { z } from 'zod';
import {
  validateModelAliases,
  type AvailableAliasModel,
  type ModelAliasRequirement,
} from './alias-validation.js';
import {
  validateIndependentPools,
  type IndependentTierPool,
  type IndependentVendorPair,
} from './independence.js';

const aliasSchema = z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,63}$/);
const nonEmptyTrimmedString = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value === value.trim());

const modelSchema = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      value === value.trim() &&
      !Array.from(value).some((character) => {
        const code = character.codePointAt(0)!;
        return code <= 31 || (code >= 127 && code <= 159);
      }),
  );

const capabilitySchema = z.enum(['streaming', 'structuredOutput']);
const fingerprintSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

const requirementSchema = z.strictObject({
  alias: aliasSchema,
  capabilities: z.array(capabilitySchema).max(2),
});

const tierMappingSchema = z.strictObject({
  tier: nonEmptyTrimmedString(256),
  primary: aliasSchema,
  fallbacks: z.array(aliasSchema).max(127),
});

const snapshotEntrySchema = z.strictObject({
  alias: aliasSchema,
  model: modelSchema,
  modelIdentity: nonEmptyTrimmedString(256),
  providerFingerprint: fingerprintSchema,
  capabilities: z.strictObject({
    streaming: z.boolean(),
    structuredOutput: z.boolean(),
  }),
});

const vendorPairSchema = z.strictObject({
  first: nonEmptyTrimmedString(256),
  second: nonEmptyTrimmedString(256),
});

const inputSchema = z.strictObject({
  tiers: z.array(tierMappingSchema).min(1).max(128),
  requirements: z.array(requirementSchema).max(512),
  snapshot: z.array(snapshotEntrySchema).max(128),
  vendorPairs: z.array(vendorPairSchema).max(128),
});

type ModelCapability = z.infer<typeof capabilitySchema>;

export interface AliasTierMapping {
  readonly tier: string;
  readonly primary: string;
  readonly fallbacks: readonly string[];
}

export interface TrustedAliasPoolSnapshotEntry extends AvailableAliasModel {
  /** Canonical underlying model identity supplied by trusted registry data. */
  readonly modelIdentity: string;
  readonly providerFingerprint: string;
}

export interface AliasPoolValidationInput {
  readonly tiers: readonly AliasTierMapping[];
  readonly requirements: readonly ModelAliasRequirement[];
  readonly snapshot: readonly TrustedAliasPoolSnapshotEntry[];
  readonly vendorPairs: readonly IndependentVendorPair[];
}

export interface ValidatedAliasPoolEntry {
  readonly alias: string;
  readonly model: string;
  readonly modelIdentity: string;
  readonly providerFingerprint: string;
}

export interface ValidatedAliasPoolResult {
  readonly aliases: readonly ValidatedAliasPoolEntry[];
  readonly tiers: readonly AliasTierMapping[];
}

/**
 * Pure offline composition of alias/capability validation and cross-tier pool independence.
 * Uses only the supplied trusted snapshot; does not infer identities from names,
 * resolve policy precedence, or activate models.
 */
export function validateAliasPoolMapping(
  input: AliasPoolValidationInput,
): ValidatedAliasPoolResult {
  const parsed = inputSchema.parse(input);

  const seenTiers = new Set<string>();
  for (const tier of parsed.tiers) {
    if (seenTiers.has(tier.tier)) {
      throw new TypeError(`Duplicate tier mapping: ${tier.tier}`);
    }
    seenTiers.add(tier.tier);
  }

  const combinedCapabilities = new Map<string, Set<ModelCapability>>();
  for (const req of parsed.requirements) {
    let caps = combinedCapabilities.get(req.alias);
    if (!caps) {
      caps = new Set<ModelCapability>();
      combinedCapabilities.set(req.alias, caps);
    }
    for (const cap of req.capabilities) {
      caps.add(cap);
    }
  }

  for (const tier of parsed.tiers) {
    if (!combinedCapabilities.has(tier.primary)) {
      combinedCapabilities.set(tier.primary, new Set<ModelCapability>());
    }
    for (const fallback of tier.fallbacks) {
      if (!combinedCapabilities.has(fallback)) {
        combinedCapabilities.set(fallback, new Set<ModelCapability>());
      }
    }
  }

  const dedupedRequirements: ModelAliasRequirement[] = Array.from(
    combinedCapabilities.entries(),
    ([aliasName, caps]) => ({
      alias: aliasName,
      capabilities: Array.from(caps),
    }),
  );

  const byAlias = new Map<string, (typeof parsed.snapshot)[number]>();
  const identityByModel = new Map<string, string>();
  for (const entry of parsed.snapshot) {
    if (byAlias.has(entry.alias)) {
      throw new TypeError(`Duplicate model alias in snapshot: ${entry.alias}`);
    }
    const existingIdentity = identityByModel.get(entry.model);
    if (existingIdentity !== undefined && existingIdentity !== entry.modelIdentity) {
      throw new TypeError(
        `Inconsistent model identity for model ${entry.model} on alias ${entry.alias}`,
      );
    }
    identityByModel.set(entry.model, entry.modelIdentity);
    byAlias.set(entry.alias, entry);
  }

  const availableModels: AvailableAliasModel[] = parsed.snapshot.map((entry) => ({
    alias: entry.alias,
    model: entry.model,
    capabilities: {
      streaming: entry.capabilities.streaming,
      structuredOutput: entry.capabilities.structuredOutput,
    },
  }));

  const resolvedAliases = validateModelAliases(dedupedRequirements, availableModels);

  const resolvedByAlias = new Map<string, (typeof parsed.snapshot)[number]>();
  const frozenAliases: ValidatedAliasPoolEntry[] = [];
  for (const resolved of resolvedAliases) {
    const snapshotEntry = byAlias.get(resolved.alias);
    if (!snapshotEntry) {
      throw new TypeError(`Missing snapshot entry for alias: ${resolved.alias}`);
    }
    if (snapshotEntry.model !== resolved.model) {
      throw new TypeError(
        `Inconsistent resolved model for alias ${resolved.alias}: expected ${snapshotEntry.model}, received ${resolved.model}`,
      );
    }
    resolvedByAlias.set(resolved.alias, snapshotEntry);
    frozenAliases.push(
      Object.freeze({
        alias: resolved.alias,
        model: resolved.model,
        modelIdentity: snapshotEntry.modelIdentity,
        providerFingerprint: snapshotEntry.providerFingerprint,
      }),
    );
  }

  const pools: IndependentTierPool[] = parsed.tiers.map((tier) => {
    const tierAliases = [tier.primary, ...tier.fallbacks];
    const members = tierAliases.map((tierAlias) => {
      const entry = resolvedByAlias.get(tierAlias);
      if (!entry) {
        throw new TypeError(`Unresolved tier alias: ${tierAlias}`);
      }
      return {
        modelIdentity: entry.modelIdentity,
        providerFingerprint: entry.providerFingerprint,
      };
    });
    return { tier: tier.tier, members };
  });

  validateIndependentPools(pools, parsed.vendorPairs);

  const frozenTiers: AliasTierMapping[] = parsed.tiers.map((tier) =>
    Object.freeze({
      tier: tier.tier,
      primary: tier.primary,
      fallbacks: Object.freeze([...tier.fallbacks]),
    }),
  );

  return Object.freeze({
    aliases: Object.freeze(frozenAliases),
    tiers: Object.freeze(frozenTiers),
  });
}
