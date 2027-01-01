import { z } from 'zod';
import {
  collectShipReadyEvidence,
  type ShipReadyHealthCollectionInput,
} from './shipready-health-collection.js';

const scopeSchema = z
  .object({
    installationId: z.number().int().positive().safe(),
    repositoryId: z.number().int().positive().safe(),
    headSha: z.string().regex(/^[0-9a-f]{40}$/),
  })
  .strict();
const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const nameSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const pageSchema = scopeSchema
  .extend({
    artifactDigest: digestSchema,
    items: z.array(z.object({ name: nameSchema }).strict()),
    nextCursor: z.string().nullable(),
  })
  .strict();

export type ShipReadyReleaseEvidenceRequest = Readonly<{
  installationId: number;
  repositoryId: number;
  headSha: string;
  artifactDigest: string;
  cursor: string | null;
}>;
export type ShipReadyReleaseEvidenceReader = (
  request: ShipReadyReleaseEvidenceRequest,
) => Promise<unknown>;
export type ShipReadyReleaseInventoryInput = Omit<
  ShipReadyHealthCollectionInput,
  'releaseEvidence'
> & {
  releaseEvidenceReader: ShipReadyReleaseEvidenceReader;
};

const MAX_ITEMS = 2000;

/** Collects bound release evidence pages and assesses the resulting snapshot. */
export async function collectShipReadyReleaseInventory(input: ShipReadyReleaseInventoryInput) {
  const scope = scopeSchema.parse(input.scope);
  const artifactDigest = digestSchema.parse(input.expectedArtifactDigest);
  const names = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  let complete = false;

  while (true) {
    let rawPage: unknown;
    try {
      rawPage = await input.releaseEvidenceReader({ ...scope, artifactDigest, cursor });
    } catch {
      break;
    }

    let page: z.output<typeof pageSchema>;
    try {
      page = pageSchema.parse(rawPage);
    } catch {
      break;
    }
    if (
      page.installationId !== scope.installationId ||
      page.repositoryId !== scope.repositoryId ||
      page.headSha !== scope.headSha ||
      page.artifactDigest !== artifactDigest
    )
      break;

    let overflow = false;
    for (const item of page.items) {
      if (!names.has(item.name)) {
        if (names.size === MAX_ITEMS) {
          overflow = true;
          break;
        }
        names.add(item.name);
      }
    }
    if (overflow) break;

    if (page.nextCursor === null) {
      complete = true;
      break;
    }
    if (page.nextCursor.length === 0 || cursors.has(page.nextCursor)) break;
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }

  const releaseEvidence = {
    complete,
    items: [...names].sort().map((name) => ({ ...scope, artifactDigest, name })),
  };
  return collectShipReadyEvidence({ ...input, releaseEvidence });
}
