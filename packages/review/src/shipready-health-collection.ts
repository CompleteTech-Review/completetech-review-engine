import { z } from 'zod';
import { assessShipReadyEvidence } from './ship-ready-evidence.js';

const scopeSchema = z
  .object({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
  })
  .strict();
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const healthObservationSchema = scopeSchema
  .extend({
    artifactDigest: digestSchema,
    status: z.enum(['healthy', 'unhealthy']),
    observedAt: z.number().finite().nonnegative(),
  })
  .strict();

export type ShipReadyHealthRequest = z.input<typeof scopeSchema> & {
  artifactDigest: string;
};
export type ShipReadyHealthReader = (request: ShipReadyHealthRequest) => Promise<unknown>;
export type ShipReadyHealthCollectionInput = {
  scope: z.input<typeof scopeSchema>;
  expectedArtifactDigest: string;
  required: readonly string[];
  provenance: {
    installationId: number;
    repositoryId: number;
    headSha: string;
    artifactDigest: string;
    verification: 'verified' | 'failed';
  } | null;
  releaseEvidence: {
    complete: boolean;
    items: Array<{
      installationId: number;
      repositoryId: number;
      headSha: string;
      artifactDigest: string;
      name: string;
    }>;
  };
  healthReader: ShipReadyHealthReader;
  now: () => number;
  maxObservationAgeMs: number;
};

/**
 * Collects an offline, caller-authorized snapshot. Reader failures and unusable
 * observations become unknown health; caller-provided evidence remains subject
 * to the assessor's scope and digest checks.
 */
export async function collectShipReadyEvidence(input: ShipReadyHealthCollectionInput) {
  const target = scopeSchema.parse(input.scope);
  const expectedArtifactDigest = digestSchema.parse(input.expectedArtifactDigest);
  const required = [...input.required];
  const provenance = input.provenance === null ? null : structuredClone(input.provenance);
  const releaseEvidence = structuredClone(input.releaseEvidence);
  const maxAge = input.maxObservationAgeMs;
  if (!Number.isFinite(maxAge) || maxAge < 0) throw new Error('Invalid health freshness bounds');

  let health: z.output<typeof healthObservationSchema> | null = null;
  try {
    const response = await input.healthReader({
      ...target,
      artifactDigest: expectedArtifactDigest,
    });
    const candidate = healthObservationSchema.parse(response);
    const now = input.now();
    if (!Number.isFinite(now) || now < 0) throw new Error('Invalid health observation time');
    const matchesScope =
      candidate.installationId === target.installationId &&
      candidate.repositoryId === target.repositoryId &&
      candidate.headSha === target.headSha;
    const age = now - candidate.observedAt;
    if (
      matchesScope &&
      candidate.artifactDigest === expectedArtifactDigest &&
      age >= 0 &&
      age <= maxAge
    )
      health = candidate;
  } catch {
    // Reader diagnostics may contain private endpoint details. Health stays unknown.
  }

  return assessShipReadyEvidence(target, required, {
    scope: target,
    artifactDigest: expectedArtifactDigest,
    provenance,
    releaseEvidence,
    health: health
      ? {
          installationId: health.installationId,
          repositoryId: health.repositoryId,
          headSha: health.headSha,
          status: health.status,
        }
      : null,
  });
}
