import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export const WORKER_DATABASE_REFERENCE_KEYS = [
  'CTR_MOCK_TENANT_DATABASE_URL',
  'CTR_SNAPSHOT_TENANT_DATABASE_URL',
  'CTR_QUEUE_METADATA_DATABASE_URL',
] as const;
export type WorkerDatabaseReferenceKey = (typeof WORKER_DATABASE_REFERENCE_KEYS)[number];
const LIMIT = 4096;

/** Resolve exactly the startup roles requested into a private environment snapshot. */
export async function resolveWorkerDatabaseReferences(
  environment: NodeJS.ProcessEnv,
  required: readonly WorkerDatabaseReferenceKey[],
): Promise<NodeJS.ProcessEnv> {
  const mode = environment['CTR_WORKER_DATABASE_REFERENCE_MODE'];
  if (mode === undefined) return { ...environment };
  try {
    if (mode !== 'files') throw new Error();
    const result = { ...environment };
    for (const key of WORKER_DATABASE_REFERENCE_KEYS) {
      const path = environment[`${key}_FILE`];
      if (!required.includes(key)) {
        if (path !== undefined) throw new Error();
        continue;
      }
      if (environment[key] !== undefined || path === undefined || path === '') throw new Error();
      const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > LIMIT) throw new Error();
        const bytes = Buffer.alloc(LIMIT + 1);
        let length = 0;
        while (length < bytes.length) {
          const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
          if (!bytesRead) break;
          length += bytesRead;
        }
        if (length > LIMIT) throw new Error();
        result[key] = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
      } finally {
        await file.close();
      }
    }
    return result;
  } catch {
    throw new Error('Invalid worker database references');
  }
}
