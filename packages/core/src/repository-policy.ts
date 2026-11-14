import { z } from 'zod';
import { resolvePolicy, type PolicyLayer, type ResolvedPolicy } from './policy-resolution.js';

/** Explicit replacement engineering contract; original §11/§15 remain unavailable. */
const key = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/);
const version = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?![\s\S])/);
/** Restricted repository-relative glob syntax; these selectors are data, never shell input. */
const path = z
  .string()
  .min(1)
  .max(256)
  .regex(
    /^(?!\/)(?!.*\/$)(?!.*\/\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*(?:^|\/)(?:[^/]+\*\*|\*\*[^/]+))[A-Za-z0-9_.*?/-]+(?![\s\S])/,
  );
const MAX_INSTRUCTION_CHARACTERS = 16_384;
// JSON Schema maxLength counts Unicode code points, not UTF-16 code units.
const instructions = z.string().refine((value) => {
  let length = 0;
  for (const _character of value) {
    if (++length > MAX_INSTRUCTION_CHARACTERS) return false;
  }
  return true;
}, 'Custom instructions exceed the character limit');

export const RepositoryPolicyThresholdsSchema = z.strictObject({
  minimumEvidenceLevel: z.enum(['static_tool', 'test_reproduced', 'runtime_verified']).optional(),
  minimumSeverity: z.enum(['blocker', 'high', 'medium', 'low', 'info']).optional(),
  minimumConfidence: z.number().min(0).max(1).optional(),
  maxInlineComments: z.number().int().min(0).max(100).optional(),
  requireVerifier: z.boolean().optional(),
  requireDataIsolation: z.boolean().optional(),
  maxReviewUnits: z.number().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  allowedProviders: z.array(key).max(64).optional(),
});

/** Parse a JSON-compatible value from a trusted base-branch fetch, not a PR-head file. */
export const RepositoryPolicySchema = z.strictObject({
  schemaVersion: z.literal(1),
  agents: z.array(key).min(1).max(30).optional(),
  paths: z
    .strictObject({
      include: z.array(path).min(1).max(128),
      exclude: z.array(path).max(128),
    })
    .optional(),
  thresholds: RepositoryPolicyThresholdsSchema.optional(),
  preset: z.strictObject({ key, version }).optional(),
  customInstructions: instructions.optional(),
});
export type RepositoryPolicy = z.infer<typeof RepositoryPolicySchema>;
const generatedSchema = z.toJSONSchema(RepositoryPolicySchema);
// Zod custom refinements do not emit JSON Schema constraints; mirror the precise bound.
export const REPOSITORY_POLICY_JSON_SCHEMA = {
  ...generatedSchema,
  properties: {
    ...generatedSchema.properties,
    customInstructions: { type: 'string', maxLength: MAX_INSTRUCTION_CHARACTERS },
  },
};

/**
 * Resolve policy-affecting settings through the existing tighten-only engine.
 * Paths/preset/instructions are selection data, not permissions or executable code.
 * A trusted caller must apply path selection only to optional work and retain mandatory work.
 */
export function resolveRepositoryPolicy(
  input: unknown,
  sourceVersion: string,
  inheritedLayers: readonly PolicyLayer[],
): { configuration: RepositoryPolicy; policy: ResolvedPolicy } {
  const configuration = RepositoryPolicySchema.parse(input);
  if (typeof sourceVersion !== 'string' || sourceVersion.length < 1 || sourceVersion.length > 256) {
    throw new Error('Invalid repository policy source version');
  }
  const repositoryLayer: PolicyLayer = {
    scope: 'repository',
    version: sourceVersion,
    values: {
      ...configuration.thresholds,
      ...(configuration.agents === undefined ? {} : { mandatoryAgents: configuration.agents }),
    },
  };
  return { configuration, policy: resolvePolicy([...inheritedLayers, repositoryLayer]) };
}
