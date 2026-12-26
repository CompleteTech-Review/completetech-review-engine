import { z } from 'zod';

const scope = z
  .object({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
  })
  .strict();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const provenance = scope
  .extend({ artifactDigest: digest, verification: z.enum(['verified', 'failed']) })
  .strict();
const item = scope.extend({ artifactDigest: digest, name }).strict();
const health = scope.extend({ status: z.enum(['healthy', 'unhealthy']) }).strict();
const snapshot = z
  .object({
    scope,
    artifactDigest: digest,
    provenance: provenance.nullable(),
    releaseEvidence: z.object({ complete: z.boolean(), items: z.array(item).max(2000) }).strict(),
    health: health.nullable(),
  })
  .strict();
type Scope = z.input<typeof scope>;
type Snapshot = z.input<typeof snapshot>;

/**
 * Assess a trusted snapshot, not raw attestations or an authorization request.
 * The caller authorizes each source, verifies signatures and provenance against
 * its trusted builder policy, and obtains a current scoped health observation.
 * Requirements and completeness must come from trusted policy and inventory.
 */
export function assessShipReadyEvidence(
  reviewScope: Scope,
  required: readonly string[],
  input: Snapshot,
) {
  const target = scope.parse(reviewScope);
  const checked = snapshot.parse(input);
  const requirements = z.array(name).min(1).max(200).parse(required);
  if (new Set(requirements).size !== requirements.length) throw new Error('duplicate requirement');
  const sameScope = (value: Scope) =>
    value.installationId === target.installationId &&
    value.repositoryId === target.repositoryId &&
    value.headSha === target.headSha;
  if (
    !sameScope(checked.scope) ||
    (checked.provenance !== null &&
      (!sameScope(checked.provenance) ||
        checked.provenance.artifactDigest !== checked.artifactDigest)) ||
    checked.releaseEvidence.items.some(
      (value) => !sameScope(value) || value.artifactDigest !== checked.artifactDigest,
    ) ||
    (checked.health !== null && !sameScope(checked.health))
  )
    throw new Error('ShipReady evidence scope mismatch');
  const present = new Set(checked.releaseEvidence.items.map((value) => value.name));
  return {
    provenance: checked.provenance?.verification ?? 'unknown',
    releaseEvidence: requirements.map((requirement) => ({
      name: requirement,
      status: present.has(requirement)
        ? 'present'
        : checked.releaseEvidence.complete
          ? 'missing'
          : 'unknown',
    })),
    health:
      checked.health === null
        ? { status: 'unknown', evidenceLevel: null }
        : { status: checked.health.status, evidenceLevel: 'runtime_verified' },
  };
}
