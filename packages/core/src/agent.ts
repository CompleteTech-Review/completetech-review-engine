import { z } from 'zod';

/** The product ships exactly thirty specialist disciplines. */
export const AGENT_COUNT = 30;

export const AgentManifestSchema = z.object({
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  disciplines: z.array(z.string().min(1)).min(1),
  appliesTo: z.array(z.string().min(1)).min(1),
  evidenceLevels: z
    .array(z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']))
    .min(1),
  severityMap: z.record(z.string(), z.enum(['blocker', 'high', 'medium', 'low', 'info'])),
  budgetWeight: z.number().positive(),
});
export type AgentManifest = z.infer<typeof AgentManifestSchema>;

const ManifestKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{1,63}$/);
// Language IDs are independent of persisted manifest/reference keys. The final
// assertion requires the absolute end, including when input contains a newline.
const LanguageIdentifierSchema = z.string().regex(/^[a-z][a-z0-9.+#-]{0,63}(?![\s\S])/);
const ManifestVersionSchema = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+$/);
const ManifestTextSchema = z.string().min(1).max(2000).regex(/\S/);
const VersionedReferenceSchema = z.strictObject({
  key: ManifestKeySchema,
  version: ManifestVersionSchema,
});
const EvidenceToolsSchema = z.array(ManifestKeySchema).max(100);
const SeverityMapSchema = z
  .unknown()
  .superRefine((input, context) => {
    // Zod records discard this property before validating their key/value schemas.
    // Inspect the raw map first so JSON input cannot lose a declaration silently.
    if (typeof input === 'object' && input !== null && Object.hasOwn(input, '__proto__')) {
      context.addIssue({
        code: 'custom',
        path: ['__proto__'],
        message: 'The reserved rule key __proto__ is not permitted',
      });
    }
    if (typeof input === 'object' && input !== null && Object.keys(input).length > 100) {
      context.addIssue({ code: 'custom', message: 'At most 100 severity rules are permitted' });
    }
  })
  .pipe(
    z.record(
      ManifestTextSchema.regex(/^(?!__proto__$)/),
      z.enum(['blocker', 'high', 'medium', 'low', 'info']),
    ),
  )
  .meta({ maxProperties: 100 });

/**
 * Replacement engineering contract v1; not a reconstruction of unavailable §6A.
 * The legacy parser above remains available to the existing fixture pipeline.
 * Declared references and limits require registry/runtime enforcement separately.
 */
export const AgentManifestV1Schema = z.strictObject({
  schemaVersion: z.literal(1),
  key: ManifestKeySchema,
  name: ManifestTextSchema,
  version: ManifestVersionSchema,
  scope: ManifestTextSchema,
  disciplines: z.array(ManifestKeySchema).min(1).max(30),
  applicability: z.strictObject({
    paths: z.array(ManifestTextSchema).min(1).max(100),
    languages: z.array(LanguageIdentifierSchema).max(100),
    changeSignals: z.array(ManifestKeySchema).max(100),
  }),
  evidenceByTier: z.strictObject({
    '0': EvidenceToolsSchema,
    '1': EvidenceToolsSchema,
    '2': EvidenceToolsSchema,
  }),
  rubricRef: VersionedReferenceSchema,
  interviewRubricRef: VersionedReferenceSchema.nullable(),
  severityMap: SeverityMapSchema,
  budgetWeight: z.number().positive(),
  budget: z.strictObject({
    maxTurns: z.number().int().min(1).max(100),
    maxInputTokens: z.number().int().min(1).max(10_000_000),
    maxOutputTokens: z.number().int().min(1).max(10_000_000),
    timeoutMs: z.number().int().min(1).max(3_600_000),
  }),
  fusion: z.strictObject({
    eligible: z.boolean(),
    attribution: z.literal('per-agent'),
  }),
  defaultPreset: VersionedReferenceSchema,
  workflowRef: VersionedReferenceSchema,
  outputs: z.array(ManifestKeySchema).min(1).max(100),
});
export type AgentManifestV1 = z.infer<typeof AgentManifestV1Schema>;

/** JSON Schema and runtime parser share the same contract, including bounds. */
export const AGENT_MANIFEST_V1_JSON_SCHEMA = z.toJSONSchema(AgentManifestV1Schema, {
  target: 'draft-2020-12',
});
