import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvaluationRuntimeProvenance } from '@ctr/db';

/** Observed installed executable bytes, not a signed build or an authenticated Git revision. */
export async function observeEvaluationRuntime(): Promise<EvaluationRuntimeProvenance> {
  const hash = createHash('sha256');
  let count = 0;
  let bytes = 0;
  const roots = [
    ['evaluation', dirname(fileURLToPath(import.meta.url))],
    ['review', dirname(fileURLToPath(import.meta.resolve('@ctr/review')))],
    ['core', dirname(fileURLToPath(import.meta.resolve('@ctr/core')))],
  ] as const;
  for (const [name, location] of roots) {
    const root = await realpath(location);
    const walk = async (directory: string, depth: number): Promise<void> => {
      if (depth > 8) throw new Error('Evaluation executable bounds exceeded');
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      if (entries.length > 512) throw new Error('Evaluation executable bounds exceeded');
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isSymbolicLink()) throw new Error('Evaluation executable symlink refused');
        if (entry.isDirectory()) {
          await walk(path, depth + 1);
          continue;
        }
        // TypeScript source is useful for source-only tests; deployed CLI hashes built JS.
        if (!/\.(?:js|mjs|ts)$/.test(entry.name) || entry.name.endsWith('.d.ts')) continue;
        const before = await lstat(path);
        if (!before.isFile() || before.size > 4 * 1024 * 1024 || ++count > 512)
          throw new Error('Evaluation executable bounds exceeded');
        const content = await readFile(path);
        const after = await lstat(path);
        bytes += content.length;
        if (
          bytes > 16 * 1024 * 1024 ||
          before.dev !== after.dev ||
          before.ino !== after.ino ||
          before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs ||
          before.ctimeMs !== after.ctimeMs ||
          content.length !== before.size
        )
          throw new Error('Evaluation executable changed');
        hash.update(name).update('\0').update(relative(root, path)).update('\0');
        hash.update(String(content.length)).update('\0').update(content).update('\0');
      }
    };
    await walk(root, 0);
  }
  return Object.freeze({
    runnerVersion: 'ctr-eval/mock-default-v1',
    nodeVersion: process.version,
    executableDigest: hash.digest('hex'),
  });
}
