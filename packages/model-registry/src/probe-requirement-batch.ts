import { z } from 'zod';
import {
  validateModelAliases,
  type AvailableAliasModel,
  type ModelAliasRequirement,
} from './alias-validation.js';
import {
  checkProbeRequirements,
  type ProbeRequirementCapability,
  type ProbeRequirementObservation,
  type ProbeRequirementTarget,
} from './probe-requirements.js';

const targetSchema = z.strictObject({
  modelId: z.string().min(1).max(200),
  modelVersion: z.number().int().positive().safe(),
  connectionId: z.string().min(1).max(200),
  connectionVersion: z.number().int().positive().safe(),
});
const probeCapability = z.enum(['structuredOutput', 'toolCalls', 'context']);
const aliasRequirement = z.strictObject({
  alias: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,63}$/),
  capabilities: z.array(z.enum(['streaming', 'structuredOutput'])).max(2),
  requiredProbeCapabilities: z.array(probeCapability).max(3),
  requiredContextTokens: z.number().int().positive().safe().optional(),
});
const snapshotEntry = z.strictObject({
  alias: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,63}$/),
  model: z.string().min(1).max(200),
  capabilities: z.strictObject({ streaming: z.boolean(), structuredOutput: z.boolean() }),
  target: targetSchema,
});
const observation = z.strictObject({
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
const inputSchema = z.strictObject({
  tenantId: z.string().uuid(),
  requirements: z.array(aliasRequirement).max(128),
  snapshot: z.array(snapshotEntry).max(128),
  observations: z.array(observation).max(128),
});

export interface ProbeRequirementBatchInput {
  /** Tenant identity bound by the trusted caller that assembled the snapshot. */
  readonly tenantId: string;
  readonly requirements: readonly (ModelAliasRequirement & {
    readonly requiredProbeCapabilities: readonly ProbeRequirementCapability[];
    readonly requiredContextTokens?: number;
  })[];
  readonly snapshot: readonly (AvailableAliasModel & { readonly target: ProbeRequirementTarget })[];
  readonly observations: readonly ProbeRequirementObservation[];
}

export interface ProbeRequirementBatchResult {
  readonly satisfied: boolean;
  readonly routes: readonly {
    readonly alias: string;
    readonly model: string;
    readonly target: ProbeRequirementTarget;
    readonly checks: readonly {
      readonly capability: ProbeRequirementCapability;
      readonly status: 'verified' | 'missing' | 'insufficient';
    }[];
  }[];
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
 * Internal result pairing the public validation outcome with the parsed
 * per-alias context limits that validation actually checked.
 */
export interface EvaluatedProbeRequirementBatch {
  readonly validation: ProbeRequirementBatchResult;
  readonly contextLimitsByAlias: ReadonlyMap<string, number>;
}

/**
 * Internal helper that parses input once and returns both the validation result
 * and the exact validated per-alias context limits used during checking.
 */
export function evaluateProbeRequirementBatch(
  input: ProbeRequirementBatchInput,
): EvaluatedProbeRequirementBatch {
  const parsed = inputSchema.parse(input);
  const aliases: ModelAliasRequirement[] = parsed.requirements.map((requirement) => ({
    alias: requirement.alias,
    capabilities: requirement.capabilities,
  }));
  const resolved = validateModelAliases(
    aliases,
    parsed.snapshot.map(({ alias, model, capabilities }) => ({ alias, model, capabilities })),
  );
  const snapshots = new Map(parsed.snapshot.map((entry) => [entry.alias, entry]));
  const requirements = new Map(parsed.requirements.map((entry) => [entry.alias, entry]));
  const observationsByTarget = new Map<string, (typeof parsed.observations)[number][]>();
  for (const item of parsed.observations) {
    const key = targetKey(item.target);
    const group = observationsByTarget.get(key) ?? [];
    group.push(item);
    observationsByTarget.set(key, group);
  }

  const contextLimitsByAlias = new Map<string, number>();
  const routes = resolved.map(({ alias, model }) => {
    const snapshot = snapshots.get(alias)!;
    if (snapshot.target.modelId !== model)
      throw new TypeError(`Model route mismatch for alias: ${alias}`);
    const requirement = requirements.get(alias)!;
    if (requirement.requiredContextTokens !== undefined) {
      contextLimitsByAlias.set(alias, requirement.requiredContextTokens);
    }
    const matches = observationsByTarget.get(targetKey(snapshot.target)) ?? [];
    // Duplicate receipts are ambiguous; never combine their individually successful fields.
    const selected = matches.length === 1 ? (matches[0] as ProbeRequirementObservation) : undefined;
    const result = checkProbeRequirements({
      target: snapshot.target,
      requiredCapabilities: requirement.requiredProbeCapabilities,
      ...(requirement.requiredContextTokens === undefined
        ? {}
        : { requiredContextTokens: requirement.requiredContextTokens }),
      ...(selected ? { observation: selected } : {}),
    });
    return Object.freeze({
      alias,
      model,
      target: Object.freeze({ ...snapshot.target }),
      checks: result.checks,
    });
  });
  return {
    validation: Object.freeze({
      satisfied: routes.every((route) =>
        route.checks.every((check) => check.status === 'verified'),
      ),
      routes: Object.freeze(routes),
    }),
    contextLimitsByAlias,
  };
}

/** Pure, tenant-scoped validation of aliases and exact-version synthetic probe evidence. */
export function validateProbeRequirementBatch(
  input: ProbeRequirementBatchInput,
): ProbeRequirementBatchResult {
  return evaluateProbeRequirementBatch(input).validation;
}
