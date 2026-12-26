import { z } from 'zod';
import { EvidenceLevelSchema, type EvidenceLevel } from './findings.js';

const scopeSchema = z
  .object({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[a-f0-9]{40}$/),
  })
  .strict();
const identity = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (value) =>
      value.trim() === value &&
      [...value].every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127),
  );
const findingSchema = z
  .object({
    headSha: scopeSchema.shape.headSha,
    rule: identity,
    target: identity,
    evidenceLevel: EvidenceLevelSchema,
  })
  .strict();
const evidenceSchema = scopeSchema
  .extend({
    tool: z.enum(['axe-core', 'pa11y', 'playwright-keyboard-focus']),
    tier: z.union([z.literal(1), z.literal(2)]),
    rule: identity,
    target: identity,
    outcome: z.enum(['failed', 'passed']),
    source: z.enum(['test', 'runtime']),
  })
  .strict();
export type AccessFirstCiScope = z.infer<typeof scopeSchema>;
export type AccessFirstCiFinding = z.infer<typeof findingSchema>;
export type AccessFirstCiEvidence = z.infer<typeof evidenceSchema>;

const rank: Record<EvidenceLevel, number> = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
};

/**
 * Evaluates an already authenticated, normalized snapshot. The caller must establish
 * tool execution, observation semantics, rule/target identity and authorization;
 * report-supplied claims must never be passed as trusted provenance.
 */
export function evaluateAccessFirstCi(
  scopeInput: AccessFirstCiScope,
  findingInput: AccessFirstCiFinding,
  evidenceInput: readonly AccessFirstCiEvidence[],
) {
  const scope = scopeSchema.parse(scopeInput);
  const finding = findingSchema.parse(findingInput);
  const evidence = z.array(evidenceSchema).max(2000).parse(evidenceInput);
  if (
    finding.headSha !== scope.headSha ||
    evidence.some(
      (item) =>
        item.installationId !== scope.installationId ||
        item.repositoryId !== scope.repositoryId ||
        item.headSha !== scope.headSha,
    )
  )
    throw new TypeError('AccessFirst CI scope mismatch');
  let evidenceLevel = finding.evidenceLevel;
  let matches = 0;
  for (const item of evidence) {
    if (item.outcome !== 'failed' || item.rule !== finding.rule || item.target !== finding.target)
      continue;
    matches++;
    const level = item.source === 'runtime' ? 'runtime_verified' : 'test_reproduced';
    if (rank[level] > rank[evidenceLevel]) evidenceLevel = level;
  }
  const message =
    evidence.length === 0
      ? 'No CI evidence was provided for AccessFirst.'
      : matches === 0
        ? 'No matching CI evidence was provided for this finding.'
        : 'Matching CI evidence was provided for this finding.';
  return Object.freeze({ evidenceLevel, card: message, summary: message });
}
