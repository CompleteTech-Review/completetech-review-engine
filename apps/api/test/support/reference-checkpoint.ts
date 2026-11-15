import { randomUUID } from 'node:crypto';
import { closeSync, openSync, renameSync, unlinkSync, writeSync } from 'node:fs';

/** Test-only atomic checkpoints. The caller supplies only bounded, sanitized data. */
export function writeReferenceCheckpoint(path: string, value: unknown): void {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > 1_000_000) throw new Error('Diagnostic artifact bound exceeded');
  const temp = `${path}.${randomUUID()}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(temp, 'wx', 0o600);
    if (writeSync(fd, bytes, 0, bytes.length, 0) !== bytes.length)
      throw new Error('Diagnostic artifact write incomplete');
    closeSync(fd);
    fd = undefined;
    renameSync(temp, path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temp); } catch { /* renamed or not created */ }
  }
}
