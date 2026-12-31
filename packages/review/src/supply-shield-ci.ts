import { z } from 'zod';
import {
  SUPPLY_SHIELD_MAX_EVIDENCE,
  SupplyShieldFindingSchema,
  type SupplyShieldFinding,
} from '@ctr/core';

const scopeFields = {
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
};
const scopeSchema = z.strictObject(scopeFields);
const levels = ['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified'] as const;
const findingSchema = z.strictObject({
  id: z.string().min(1).max(200).regex(/\S/),
  headSha: scopeFields.headSha,
  evidenceLevel: z.enum(levels),
});
const evidenceSchema = z.strictObject({
  ...scopeFields,
  findingId: z.string().min(1).max(200).regex(/\S/),
  tier: z.union([z.literal(1), z.literal(2)]),
  kind: z.enum(['cosign-verification', 'built-image-scan']),
  source: z.enum(['test', 'runtime']),
  outcome: z.enum(['reproduced', 'not_reproduced']),
});
const snapshotSchema = z.strictObject({
  scope: scopeSchema,
  complete: z.boolean(),
  evidence: z.array(evidenceSchema).max(10000),
});

/**
 * Offline projection of independently authorized and verified CI observations.
 * The caller must establish current scope, completeness, tool provenance, outcome,
 * and the finding correlation. Uploaded fields alone do not establish these facts.
 */
export function evaluateSupplyShieldCi(
  scopeInput: unknown,
  findingInput: unknown,
  snapshotInput: unknown,
) {
  const scope = scopeSchema.parse(scopeInput);
  const finding = findingSchema.parse(findingInput);
  const snapshot = snapshotSchema.parse(snapshotInput);
  const sameScope = (other: z.infer<typeof scopeSchema>) =>
    other.installationId === scope.installationId &&
    other.repositoryId === scope.repositoryId &&
    other.headSha === scope.headSha;
  if (
    finding.headSha !== scope.headSha ||
    !sameScope(snapshot.scope) ||
    snapshot.evidence.some((item) => !sameScope(item))
  )
    throw new Error('CI evidence scope mismatch');

  let rank = levels.indexOf(finding.evidenceLevel);
  if (snapshot.complete) {
    for (const item of snapshot.evidence) {
      if (item.findingId === finding.id && item.outcome === 'reproduced')
        rank = Math.max(rank, item.source === 'runtime' ? 3 : 2);
    }
  }
  const message = !snapshot.complete
    ? 'SupplyShield CI evidence availability is unknown.'
    : snapshot.evidence.length === 0
      ? 'No SupplyShield CI evidence is available.'
      : 'SupplyShield CI evidence is available.';
  return { evidenceLevel: levels[rank]!, card: message, summary: message };
}

const findingIdentitySchema = z.strictObject({
  id: z.string().min(1).max(200).regex(/\S/),
  headSha: scopeFields.headSha,
});

/**
 * Applies the SupplyShield finding-kind ceiling after the shared CI assessment.
 * The separately supplied identity must be bound by the caller to the finding;
 * it is the correlation key for evidence and is not inferred from observations.
 */
export function evaluateSupplyShieldFindingCi(
  scopeInput: unknown,
  identityInput: unknown,
  findingInput: unknown,
  snapshotInput: unknown,
) {
  const scope = scopeSchema.parse(scopeInput);
  const identity = findingIdentitySchema.parse(identityInput);
  const finding: SupplyShieldFinding = SupplyShieldFindingSchema.parse(findingInput);
  if (
    identity.id !== finding.id ||
    identity.headSha !== finding.headSha ||
    identity.headSha !== scope.headSha
  )
    throw new Error('SupplyShield finding identity mismatch');

  const assessment = evaluateSupplyShieldCi(
    scope,
    { id: identity.id, headSha: identity.headSha, evidenceLevel: finding.evidenceLevel },
    snapshotInput,
  );
  const ceiling = SUPPLY_SHIELD_MAX_EVIDENCE[finding.kind];
  const evidenceLevel =
    levels.indexOf(assessment.evidenceLevel) > levels.indexOf(ceiling)
      ? ceiling
      : assessment.evidenceLevel;
  const validatedFinding = SupplyShieldFindingSchema.parse({ ...finding, evidenceLevel });
  return { ...assessment, evidenceLevel, finding: validatedFinding };
}
