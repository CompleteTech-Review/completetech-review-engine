import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { publishSnapshotArtifact } from '../src/snapshot-artifact.js';
import type { PullRequestSnapshot } from '../src/snapshot.js';

const directories: string[] = [];
async function directory() {
  const path = await mkdtemp(join(tmpdir(), 'ctr-snapshot-artifact-'));
  directories.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
function snapshot(): PullRequestSnapshot {
  const content = {
    schemaVersion: 1 as const,
    app: 'review' as const,
    installationId: 41,
    repositoryId: 72,
    owner: 'owner',
    repo: 'repo',
    pullNumber: 3,
    headSha: 'a'.repeat(40),
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [],
    diff: '',
  };
  return {
    ...content,
    contentHash: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
  };
}

it('publishes complete private bytes atomically and refuses an existing artifact', async () => {
  const root = await directory();
  const capture = snapshot();
  const path = await publishSnapshotArtifact(capture, root);
  const initial = await readFile(path, 'utf8');
  expect(JSON.parse(initial)).toEqual(capture);
  expect((await stat(path)).mode & 0o777).toBe(0o600);
  await expect(publishSnapshotArtifact(capture, root)).rejects.toThrow('publication failed');
  expect(await readFile(path, 'utf8')).toBe(initial);
  expect(await readdir(root)).toEqual([`${capture.contentHash}.json`]);
});

it('allows exactly one concurrent publication without a partial visible artifact', async () => {
  const root = await directory();
  const capture = snapshot();
  const results = await Promise.allSettled([
    publishSnapshotArtifact(capture, root),
    publishSnapshotArtifact(capture, root),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  expect(await readdir(root)).toEqual([`${capture.contentHash}.json`]);
  expect(JSON.parse(await readFile(join(root, `${capture.contentHash}.json`), 'utf8'))).toEqual(
    capture,
  );
});

it('rejects modified content and cancelled publication without leaving files', async () => {
  const root = await directory();
  await expect(publishSnapshotArtifact({ ...snapshot(), diff: 'changed' }, root)).rejects.toThrow(
    'publication failed',
  );
  await expect(publishSnapshotArtifact(snapshot(), root, AbortSignal.abort())).rejects.toThrow(
    'publication failed',
  );
  expect(await readdir(root)).toEqual([]);
});

it('requires a private existing absolute output directory and redacts filesystem diagnostics', async () => {
  const root = await directory();
  await chmod(root, 0o755);
  for (const path of [root, 'relative-secret-path', join(root, 'SECRET_MISSING_PATH')]) {
    await expect(publishSnapshotArtifact(snapshot(), path)).rejects.toMatchObject({
      message: 'Snapshot artifact publication failed',
    });
  }
  expect(await readdir(root)).toEqual([]);
});
