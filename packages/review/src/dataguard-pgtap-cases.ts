import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assessDataGuardEvidence } from './data-guard-evidence.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const scopeSchema = z.strictObject({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: sha,
});
const identity = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value.trim().length > 0);
const coordinateSchema = z.strictObject({
  scope: scopeSchema,
  file: identity,
  ordinal: z.number().int().positive().safe(),
  suiteIdentity: identity,
  tier: z.number().int().positive().safe(),
});
const inputSchema = z.strictObject({
  scope: scopeSchema,
  currentScope: scopeSchema,
  finding: z.strictObject({
    id: identity,
    headSha: sha,
    evidenceLevel: z.enum(['model_inferred', 'static_tool']),
  }),
  complete: z.boolean().default(true),
  suite: z.strictObject({
    identity,
    planned: z.number().int().nonnegative().safe(),
    bailed: z.boolean(),
    truncated: z.boolean(),
  }),
  observations: z
    .array(
      coordinateSchema.extend({
        outcome: z.enum(['passed', 'failed', 'skipped', 'expected_failure', 'inconclusive']),
        association: coordinateSchema.extend({
          trusted: z.literal(true).or(z.literal(false)),
          findingId: identity,
        }),
        // Caller-decoded diagnostic fields are accepted but never copied to output.
        assertionText: z.string().optional(),
        sql: z.string().optional(),
      }),
    )
    .max(1000),
});

function sameScope(left: z.infer<typeof scopeSchema>, right: z.infer<typeof scopeSchema>) {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha
  );
}

function sameCoordinate(
  left: z.infer<typeof coordinateSchema>,
  right: z.infer<typeof coordinateSchema>,
) {
  return (
    sameScope(left.scope, right.scope) &&
    left.file === right.file &&
    left.ordinal === right.ordinal &&
    left.suiteIdentity === right.suiteIdentity &&
    left.tier === right.tier
  );
}

/**
 * Converts caller-decoded pgTAP observations into the existing offline evidence
 * assessor. Trust, execution and the finding association must be established by
 * the caller; this adapter does not parse pgTAP output or authenticate artifacts.
 */
export function assessDataGuardPgTapCases(input: unknown) {
  const parsed = inputSchema.parse(input);
  const current = sameScope(parsed.scope, parsed.currentScope);
  const suiteComplete =
    parsed.suite.planned === parsed.observations.length &&
    !parsed.suite.bailed &&
    !parsed.suite.truncated;
  const evidence = parsed.observations.flatMap((observation) => {
    const associationMatches =
      observation.association.trusted &&
      observation.association.findingId === parsed.finding.id &&
      sameCoordinate(observation, observation.association);
    const validCase =
      current &&
      suiteComplete &&
      sameScope(observation.scope, parsed.scope) &&
      observation.suiteIdentity === parsed.suite.identity &&
      observation.tier === 1 &&
      associationMatches &&
      observation.outcome === 'failed';
    if (!validCase) return [];

    const evidenceRef = createHash('sha256')
      .update(
        JSON.stringify([
          observation.scope.installationId,
          observation.scope.repositoryId,
          observation.scope.headSha,
          observation.suiteIdentity,
          observation.file,
          observation.ordinal,
        ]),
      )
      .digest('hex');
    return [
      {
        ...parsed.scope,
        findingId: parsed.finding.id,
        tool: 'pgtap' as const,
        tier: 1 as const,
        outcome: 'reproduced' as const,
        source: 'test' as const,
        evidenceLevel: 'test_reproduced' as const,
        evidenceRef,
      },
    ];
  });

  return assessDataGuardEvidence({
    scope: parsed.scope,
    finding: parsed.finding,
    complete: parsed.complete && current && suiteComplete,
    evidence,
  });
}
