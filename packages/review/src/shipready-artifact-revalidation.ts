import { z } from 'zod';
import {
  collectShipReadyEvidence,
  type ShipReadyHealthCollectionInput,
} from './shipready-health-collection.js';

const artifactBindingSchema = z
  .object({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
    artifactDigest: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export type ShipReadyArtifactBinding = z.input<typeof artifactBindingSchema>;
export type ShipReadyArtifactReader = Readonly<{
  readArtifact(): Promise<unknown>;
}>;
export type ShipReadyArtifactRevalidationResult =
  | { status: 'available'; assessment: Awaited<ReturnType<typeof collectShipReadyEvidence>> }
  | { status: 'unavailable'; reason: 'artifact_changed' | 'scope_changed' | 'reader_failure' };

function sameBinding(left: ShipReadyArtifactBinding, right: ShipReadyArtifactBinding): boolean {
  return (
    left.installationId === right.installationId &&
    left.repositoryId === right.repositoryId &&
    left.headSha === right.headSha &&
    left.artifactDigest === right.artifactDigest
  );
}

function unavailableFor(
  expected: ShipReadyArtifactBinding,
  observed: ShipReadyArtifactBinding,
): 'artifact_changed' | 'scope_changed' {
  if (
    expected.installationId !== observed.installationId ||
    expected.repositoryId !== observed.repositoryId ||
    expected.headSha !== observed.headSha
  )
    return 'scope_changed';
  return 'artifact_changed';
}

async function observe(
  reader: ShipReadyArtifactReader,
): Promise<ShipReadyArtifactBinding | undefined> {
  try {
    return artifactBindingSchema.parse(await reader.readArtifact());
  } catch {
    return undefined;
  }
}

/** Collect health evidence only while independent authoritative artifact reads match the request. */
export async function collectShipReadyEvidenceWithArtifactRevalidation(
  input: ShipReadyHealthCollectionInput,
  reader: ShipReadyArtifactReader,
): Promise<ShipReadyArtifactRevalidationResult> {
  let expected: ShipReadyArtifactBinding;
  try {
    expected = artifactBindingSchema.parse({
      ...input.scope,
      artifactDigest: input.expectedArtifactDigest,
    });
  } catch {
    return { status: 'unavailable', reason: 'reader_failure' };
  }

  const before = await observe(reader);
  if (!before) return { status: 'unavailable', reason: 'reader_failure' };
  if (!sameBinding(expected, before))
    return { status: 'unavailable', reason: unavailableFor(expected, before) };

  const assessment = await collectShipReadyEvidence(input);
  const after = await observe(reader);
  if (!after) return { status: 'unavailable', reason: 'reader_failure' };
  if (!sameBinding(expected, after))
    return { status: 'unavailable', reason: unavailableFor(expected, after) };

  return { status: 'available', assessment };
}
