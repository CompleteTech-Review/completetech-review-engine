import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, mkdtemp, open, readdir, rm, symlink, writeFile } from 'node:fs/promises';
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
// Inspect metadata and bytes through the same inode, without following a replacement symlink.
async function readArtifact(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return { bytes: await file.readFile('utf8'), info: await file.stat() };
  } finally {
    await file.close();
  }
}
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
  const initial = await readArtifact(path);
  expect(JSON.parse(initial.bytes)).toEqual(capture);
  expect(initial.info.mode & 0o777).toBe(0o600);
  await expect(publishSnapshotArtifact(capture, root)).rejects.toThrow('publication failed');
  const retained = await readArtifact(path);
  expect(retained.bytes).toBe(initial.bytes);
  expect(retained.info.ino).toBe(initial.info.ino);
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
  expect(JSON.parse((await readArtifact(join(root, `${capture.contentHash}.json`))).bytes)).toEqual(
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

it('refuses a symlink artifact without following it or modifying its target', async () => {
  const root = await directory();
  const outside = await directory();
  const target = join(outside, 'unrelated.json');
  const original = 'unrelated private bytes\n';
  await writeFile(target, original, { mode: 0o600 });
  const capture = snapshot();
  const destination = join(root, `${capture.contentHash}.json`);
  await symlink(target, destination);
  await expect(publishSnapshotArtifact(capture, root)).rejects.toThrow('publication failed');
  await expect(readArtifact(destination)).rejects.toMatchObject({ code: 'ELOOP' });
  expect((await readArtifact(target)).bytes).toBe(original);
  expect(await readdir(root)).toEqual([`${capture.contentHash}.json`]);
});
