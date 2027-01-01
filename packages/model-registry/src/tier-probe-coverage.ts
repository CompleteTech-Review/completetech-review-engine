import { z } from 'zod';
import {
  checkProbeRequirements,
  type ProbeRequirementCapability,
  type ProbeRequirementObservation,
  type ProbeRequirementTarget,
} from './probe-requirements.js';
import { tierInventoryKey, type TierReadbackSnapshot } from './tier-readback.js';

const nonEmptyTrimmedString = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value === value.trim());

const fingerprintSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const positiveModelVersion = z.number().int().positive().max(2_147_483_647);
const positiveSafeVersion = z.number().int().positive().safe();
const probeCapabilitySchema = z.enum(['structuredOutput', 'toolCalls', 'context']);

const targetSchema = z.strictObject({
  modelId: nonEmptyTrimmedString(200),
  modelVersion: positiveModelVersion,
  connectionId: nonEmptyTrimmedString(200),
  connectionVersion: positiveSafeVersion,
});

const bindingSchema = z.strictObject({
  modelIdentity: nonEmptyTrimmedString(256),
  providerFingerprint: fingerprintSchema,
  connectionId: nonEmptyTrimmedString(200),
  connectionVersion: positiveSafeVersion,
});

const requirementSchema = z.strictObject({
  tier: nonEmptyTrimmedString(256),
  requiredProbeCapabilities: z.array(probeCapabilitySchema).max(3),
  requiredContextTokens: z.number().int().positive().safe().optional(),
});

const observationSchema = z.strictObject({
  target: targetSchema,
  structuredOutput: z.strictObject({ observed: z.boolean() }).optional(),
  toolCall: z
    .strictObject({
      completed: z.boolean(),
      callId: z.string().max(200),
      resultCallId: z.string().max(200),
    })
    .optional(),
  acceptedContextTokens: z.number().int().nonnegative().safe().optional(),
});

const MAX_ITEMS = 128;

export interface TierProbeConnectionBinding {
  /** Independently sourced canonical model identity, checked against readback. */
  readonly modelIdentity: string;
  /** Independently sourced provider fingerprint, checked against readback. */
  readonly providerFingerprint: string;
  /** Exact connection identifier bound to this model version. */
  readonly connectionId: string;
  /** Exact positive integer connection version bound to this model version. */
  readonly connectionVersion: number;
}

export interface TierProbeRequirement {
  readonly tier: string;
  /** Applied to every versioned member in the tier, including fallbacks. */
  readonly requiredProbeCapabilities: readonly ProbeRequirementCapability[];
  readonly requiredContextTokens?: number;
}

export interface TierProbeCoverageInput {
  readonly readback: TierReadbackSnapshot;
  /** Keys must be generated with tierInventoryKey(modelId, modelVersion). */
  readonly bindings: ReadonlyMap<string, TierProbeConnectionBinding>;
  readonly requirements: readonly TierProbeRequirement[];
  readonly observations: readonly ProbeRequirementObservation[];
}

export interface TierProbeCheckResult {
  readonly capability: ProbeRequirementCapability;
  readonly status: 'verified' | 'missing' | 'insufficient';
}

export interface TierProbeMemberCoverage {
  readonly modelId: string;
  readonly modelVersion: number;
  readonly connectionId: string;
  readonly connectionVersion: number;
  readonly role: 'primary' | 'fallback';
  readonly checks: readonly TierProbeCheckResult[];
}

export interface TierProbeTierCoverage {
  readonly tier: string;
  readonly satisfied: boolean;
  readonly members: readonly TierProbeMemberCoverage[];
}

export interface TierProbeCoverageIssue {
  readonly tier: string;
  readonly modelId: string;
  readonly modelVersion: number;
  readonly connectionId: string;
  readonly connectionVersion: number;
  readonly capability: ProbeRequirementCapability;
  readonly status: 'missing' | 'insufficient';
}

export interface TierProbeCoverageResult {
  readonly satisfied: boolean;
  readonly tiers: readonly TierProbeTierCoverage[];
  readonly issues: readonly TierProbeCoverageIssue[];
}

function targetKey(target: ProbeRequirementTarget): string {
  return JSON.stringify([
    target.modelId,
    target.modelVersion,
    target.connectionId,
    target.connectionVersion,
  ]);
}

/**
 * Joins a validated versioned tier readback snapshot to independently supplied
 * exact connection bindings and synthetic probe observations. Every primary and
 * fallback member is checked via checkProbeRequirements without exposing call
 * identifiers, invoking live probes, writing storage, or activating routing.
 */
export function evaluateTierProbeCoverage(input: TierProbeCoverageInput): TierProbeCoverageResult {
  if (
    !input ||
    !input.readback ||
    !Array.isArray(input.readback.tiers) ||
    input.readback.tiers.length < 1 ||
    input.readback.tiers.length > MAX_ITEMS ||
    !(input.bindings instanceof Map) ||
    !Array.isArray(input.requirements) ||
    input.requirements.length < 1 ||
    input.requirements.length > MAX_ITEMS ||
    !Array.isArray(input.observations) ||
    input.observations.length > MAX_ITEMS
  ) {
    throw new TypeError('Invalid tier probe coverage input');
  }

  const requirementsByTier = new Map<
    string,
    {
      readonly requiredProbeCapabilities: readonly ProbeRequirementCapability[];
      readonly requiredContextTokens?: number;
    }
  >();
  for (const rawRequirement of input.requirements) {
    const requirement = requirementSchema.parse(rawRequirement);
    if (requirementsByTier.has(requirement.tier)) {
      throw new TypeError(`Duplicate probe requirements for tier: ${requirement.tier}`);
    }
    if (
      new Set(requirement.requiredProbeCapabilities).size !==
      requirement.requiredProbeCapabilities.length
    ) {
      throw new TypeError(`Duplicate capability requirement for tier: ${requirement.tier}`);
    }
    const requiresContext = requirement.requiredProbeCapabilities.includes('context');
    if (requiresContext !== (requirement.requiredContextTokens !== undefined)) {
      throw new TypeError(
        `Context requirements need an explicit token count for tier: ${requirement.tier}`,
      );
    }
    requirementsByTier.set(requirement.tier, {
      requiredProbeCapabilities: [...requirement.requiredProbeCapabilities],
      ...(requirement.requiredContextTokens === undefined
        ? {}
        : { requiredContextTokens: requirement.requiredContextTokens }),
    });
  }

  const observationsByTarget = new Map<string, ProbeRequirementObservation[]>();
  for (const rawObservation of input.observations) {
    const parsed = observationSchema.parse(rawObservation) as ProbeRequirementObservation;
    const key = targetKey(parsed.target);
    const group = observationsByTarget.get(key) ?? [];
    group.push(parsed);
    observationsByTarget.set(key, group);
  }

  const readbackTiers = new Set<string>();
  const tiers: TierProbeTierCoverage[] = [];
  const issues: TierProbeCoverageIssue[] = [];

  for (const tier of input.readback.tiers) {
    if (!tier || typeof tier.tier !== 'string' || tier.tier.length < 1 || tier.tier.length > 256) {
      throw new TypeError('Invalid readback tier entry');
    }
    if (tier.tier !== tier.tier.trim()) {
      throw new TypeError('Invalid readback tier entry');
    }
    if (readbackTiers.has(tier.tier)) {
      throw new TypeError(`Duplicate readback tier: ${tier.tier}`);
    }
    readbackTiers.add(tier.tier);

    const requirement = requirementsByTier.get(tier.tier);
    if (!requirement) {
      throw new TypeError(`Missing probe requirements for tier: ${tier.tier}`);
    }
    if (
      !Array.isArray(tier.members) ||
      tier.members.length < 1 ||
      tier.members.length > MAX_ITEMS
    ) {
      throw new TypeError(`Tier ${tier.tier} has no valid readback members`);
    }

    const seenMembers = new Set<string>();
    const members: TierProbeMemberCoverage[] = [];

    for (let index = 0; index < tier.members.length; index += 1) {
      const member = tier.members[index]!;
      if (
        !member ||
        typeof member.modelId !== 'string' ||
        member.modelId.length < 1 ||
        member.modelId.length > 200 ||
        member.modelId !== member.modelId.trim() ||
        !Number.isSafeInteger(member.modelVersion) ||
        member.modelVersion < 1 ||
        member.modelVersion > 2_147_483_647
      ) {
        throw new TypeError(`Invalid readback member in tier: ${tier.tier}`);
      }

      const key = tierInventoryKey(member.modelId, member.modelVersion);
      if (seenMembers.has(key)) {
        throw new TypeError(
          `Duplicate member ${member.modelId}@${member.modelVersion} in tier: ${tier.tier}`,
        );
      }
      seenMembers.add(key);

      const rawBinding = input.bindings.get(key);
      if (rawBinding === undefined) {
        throw new TypeError(
          `Missing connection binding for ${member.modelId}@${member.modelVersion}`,
        );
      }
      const binding = bindingSchema.parse(rawBinding);
      if (binding.modelIdentity !== member.modelIdentity) {
        throw new TypeError(
          `Canonical identity mismatch for ${member.modelId}@${member.modelVersion}`,
        );
      }
      if (binding.providerFingerprint !== member.providerFingerprint) {
        throw new TypeError(
          `Provider fingerprint mismatch for ${member.modelId}@${member.modelVersion}`,
        );
      }

      const target: ProbeRequirementTarget = {
        modelId: member.modelId,
        modelVersion: member.modelVersion,
        connectionId: binding.connectionId,
        connectionVersion: binding.connectionVersion,
      };
      const matches = observationsByTarget.get(targetKey(target)) ?? [];
      // Duplicate observations for one exact target are ambiguous; never merge partial fields.
      const selected = matches.length === 1 ? matches[0] : undefined;

      const checkResult = checkProbeRequirements({
        target,
        requiredCapabilities: requirement.requiredProbeCapabilities,
        ...(requirement.requiredContextTokens === undefined
          ? {}
          : { requiredContextTokens: requirement.requiredContextTokens }),
        ...(selected ? { observation: selected } : {}),
      });

      const frozenChecks: TierProbeCheckResult[] = checkResult.checks.map((check) =>
        Object.freeze({ capability: check.capability, status: check.status }),
      );

      for (const check of frozenChecks) {
        if (check.status !== 'verified') {
          issues.push(
            Object.freeze({
              tier: tier.tier,
              modelId: member.modelId,
              modelVersion: member.modelVersion,
              connectionId: binding.connectionId,
              connectionVersion: binding.connectionVersion,
              capability: check.capability,
              status: check.status,
            }),
          );
        }
      }

      members.push(
        Object.freeze({
          modelId: member.modelId,
          modelVersion: member.modelVersion,
          connectionId: binding.connectionId,
          connectionVersion: binding.connectionVersion,
          role: index === 0 ? 'primary' : 'fallback',
          checks: Object.freeze(frozenChecks),
        }),
      );
    }

    tiers.push(
      Object.freeze({
        tier: tier.tier,
        satisfied: members.every((member) =>
          member.checks.every((check) => check.status === 'verified'),
        ),
        members: Object.freeze(members),
      }),
    );
  }

  for (const tier of requirementsByTier.keys()) {
    if (!readbackTiers.has(tier)) {
      throw new TypeError(`Probe requirements reference missing tier: ${tier}`);
    }
  }

  return Object.freeze({
    satisfied: issues.length === 0,
    tiers: Object.freeze(tiers),
    issues: Object.freeze(issues),
  });
}
