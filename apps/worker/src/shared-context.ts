import {
  createSharedContextArtifactRepository,
  type AdmittedCaptureReader,
  type TenantDatabase,
} from '@ctr/db';
import { openEnvelope, sealEnvelope, type KeyService } from '@ctr/evidence';
import { consumeSharedPrContext } from '@ctr/review';

/** Maximum encoded plaintext supported by the local evidence envelope and migration 0057. */
export const LOCAL_SHARED_CONTEXT_MAX_BYTES = 4 * 1024 * 1024;

/** The operator supplies the key service and read cutoff. Archival and purge are separate.
 * An admitted snapshot can exceed this opt-in profile. A budget_exceeded result
 * requires a different approved execution profile, not another identical attempt.
 */
export function createLocalSharedContext(
  database: TenantDatabase,
  reader: AdmittedCaptureReader,
  keys: KeyService,
  expiresAt: string,
) {
  const repository = createSharedContextArtifactRepository(
    database,
    {
      seal: (plaintext, binding) => sealEnvelope(plaintext, binding, keys),
      open: (ciphertext, binding) => openEnvelope(ciphertext, binding, keys),
    },
    expiresAt,
  );
  return {
    async load(tenantId: string, runId: string, expectedHeadSha: string, signal?: AbortSignal) {
      return consumeSharedPrContext(
        reader,
        repository,
        {
          tenantId,
          runId,
          expectedHeadSha,
          budgetBytes: LOCAL_SHARED_CONTEXT_MAX_BYTES,
        },
        signal,
      );
    },
  };
}
