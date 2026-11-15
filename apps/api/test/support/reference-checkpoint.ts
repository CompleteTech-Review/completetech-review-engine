import { randomUUID } from 'node:crypto';
import { closeSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';

/** Test-only atomic checkpoints. The caller supplies only bounded, sanitized data. */
export function writeReferenceCheckpoint(
  path: string,
  value: unknown,
  write: typeof writeSync = writeSync,
): void {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > 1_000_000) throw new Error('Diagnostic artifact bound exceeded');
  const temp = `${path}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(temp, 'wx', 0o600);
    if (write(fd, bytes, 0, bytes.length, 0) !== bytes.length)
      throw new Error('Diagnostic artifact write incomplete');
    closeSync(fd);
    fd = undefined;
    renameSync(temp, path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    try {
      unlinkSync(temp);
    } catch {
      /* renamed or not created */
    }
  }
}

/** Parse untrusted fixture receipts without exporting their contents. */
export function classifyReceipts(bodies: string[], expected: Map<string, number>) {
  const seen = new Set<string>();
  const matched = new Set<number>();
  let invalid = 0;
  let duplicate = 0;
  let unexpected = 0;
  for (const body of bodies) {
    try {
      const value: unknown = JSON.parse(body);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      const record = value as Record<string, unknown>;
      if (
        Object.keys(record).length !== 2 ||
        record['version'] !== 1 ||
        typeof record['id'] !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(record['id'])
      )
        throw new Error();
      const id = record['id'];
      if (seen.has(id)) {
        duplicate++;
        continue;
      }
      seen.add(id);
      const index = expected.get(id);
      if (index === undefined) unexpected++;
      else matched.add(index);
    } catch {
      invalid++;
    }
  }
  return { matched: [...matched], invalid, duplicate, unexpected };
}

export async function checkpointQuery<T>(work: () => Promise<T>, failed: () => void): Promise<T> {
  try {
    return await work();
  } catch (error) {
    failed();
    throw error;
  }
}
