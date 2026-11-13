import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { PullRequestSnapshot } from './snapshot.js';

export class SnapshotArtifactError extends Error {
  constructor() {
    super('Snapshot artifact publication failed');
    this.name = 'SnapshotArtifactError';
  }
}

/** The operator owns the directory and its ancestors. Existing artifacts are never overwritten. */
export async function publishSnapshotArtifact(
  snapshot: PullRequestSnapshot,
  directory: string,
  signal?: AbortSignal,
): Promise<string> {
  let temporary: string | undefined;
  let directoryHandle;
  try {
    if (!isAbsolute(directory) || signal?.aborted) throw new SnapshotArtifactError();
    directoryHandle = await open(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const info = await directoryHandle.stat();
    if (
      !info.isDirectory() ||
      (info.mode & 0o077) !== 0 ||
      (typeof process.getuid === 'function' && info.uid !== process.getuid())
    )
      throw new SnapshotArtifactError();
    const { contentHash, ...content } = snapshot;
    if (
      !/^[0-9a-f]{64}$/.test(contentHash) ||
      createHash('sha256').update(JSON.stringify(content)).digest('hex') !== contentHash
    )
      throw new SnapshotArtifactError();
    const final = join(directory, `${contentHash}.json`);
    temporary = join(directory, `.ctr-snapshot-${randomUUID()}.tmp`);
    const file = await open(temporary, 'wx', 0o600);
    try {
      await file.writeFile(`${JSON.stringify(snapshot)}\n`, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    if (signal?.aborted) throw new SnapshotArtifactError();
    // A hard link publishes the fully written inode atomically and fails if the name exists.
    await link(temporary, final);
    await directoryHandle.sync();
    return final;
  } catch {
    throw new SnapshotArtifactError();
  } finally {
    if (temporary) await unlink(temporary).catch(() => {});
    await directoryHandle?.close().catch(() => {});
  }
}
