import {
  createSharedContextArtifactRepository,
  type AdmittedCaptureReader,
  type TenantDatabase,
} from '@ctr/db';
import { openEnvelope, sealEnvelope, type KeyService } from '@ctr/evidence';
import { consumeSharedPrContext } from '@ctr/review';

/** The operator supplies the key service and read cutoff. Archival and purge are separate. */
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
          budgetBytes: 4 * 1024 * 1024,
        },
        signal,
      );
    },
  };
}
