import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, realpath, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvaluationRuntimeProvenance } from '@ctr/db';

/** Observed installed executable bytes, not a signed build or an authenticated Git revision. */
export async function observeEvaluationRuntime(): Promise<EvaluationRuntimeProvenance> {
  if (process.platform !== 'linux')
    throw new Error('Evaluation executable observation unavailable');
  const hash = createHash('sha256');
  let count = 0;
  let directories = 0;
  let bytes = 0;
  const roots = [
    ['evaluation', dirname(fileURLToPath(import.meta.url))],
    ['review', dirname(fileURLToPath(import.meta.resolve('@ctr/review')))],
    ['core', dirname(fileURLToPath(import.meta.resolve('@ctr/core')))],
  ] as const;
  for (const [name, location] of roots) {
    const canonical = await realpath(location);
    const root = await open(
      canonical,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      if ((await realpath(`/proc/self/fd/${root.fd}`)) !== canonical)
        throw new Error('Evaluation executable changed');
      const walk = async (directory: FileHandle, prefix: string, depth: number): Promise<void> => {
        if (depth > 8 || ++directories > 512)
          throw new Error('Evaluation executable bounds exceeded');
        const entries = await readdir(`/proc/self/fd/${directory.fd}`, { withFileTypes: true });
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        if (entries.length > 512) throw new Error('Evaluation executable bounds exceeded');
        for (const entry of entries) {
          if (entry.isSymbolicLink()) throw new Error('Evaluation executable symlink refused');
          const path = `/proc/self/fd/${directory.fd}/${entry.name}`;
          const relative = join(prefix, entry.name);
          if (entry.isDirectory()) {
            const child = await open(
              path,
              constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
            );
            try {
              await walk(child, relative, depth + 1);
            } finally {
              await child.close();
            }
            continue;
          }
          // TypeScript source is useful for source-only tests; deployed CLI hashes built JS.
          if (!/\.(?:js|mjs|ts)$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
          const file = await open(
            path,
            constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
          );
          try {
            const before = await file.stat({ bigint: true });
            if (!before.isFile() || before.size > 4n * 1024n * 1024n || ++count > 512)
              throw new Error('Evaluation executable bounds exceeded');
            const chunks: Buffer[] = [];
            let size = 0;
            while (true) {
              const chunk = Buffer.alloc(
                Math.min(32 * 1024, 4 * 1024 * 1024 - size + 1, 16 * 1024 * 1024 - bytes + 1),
              );
              const { bytesRead } = await file.read(chunk, 0, chunk.length, null);
              if (!bytesRead) break;
              size += bytesRead;
              bytes += bytesRead;
              if (size > 4 * 1024 * 1024 || bytes > 16 * 1024 * 1024)
                throw new Error('Evaluation executable bounds exceeded');
              chunks.push(chunk.subarray(0, bytesRead));
            }
            const after = await file.stat({ bigint: true });
            if (
              before.size !== after.size ||
              before.mtimeNs !== after.mtimeNs ||
              before.ctimeNs !== after.ctimeNs ||
              BigInt(size) !== before.size
            )
              throw new Error('Evaluation executable changed');
            hash.update(name).update('\0').update(relative).update('\0');
            hash.update(String(size)).update('\0').update(Buffer.concat(chunks, size)).update('\0');
          } finally {
            await file.close();
          }
        }
      };
      await walk(root, '', 0);
    } finally {
      await root.close();
    }
  }
  return Object.freeze({
    runnerVersion: 'ctr-eval/mock-default-v1',
    nodeVersion: process.version,
    executableDigest: hash.digest('hex'),
  });
}
