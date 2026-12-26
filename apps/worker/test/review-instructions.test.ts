import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, TenantDatabase } from '@ctr/db';
import type { BaseConfigClient, SnapshotFile } from '@ctr/github-app';

const ports = vi.hoisted(() => ({ inspect: vi.fn(), bind: vi.fn() }));
vi.mock('@ctr/db', () => ({ openReviewConfigStore: () => ports }));
import { createReviewInstructions } from '../src/review-instructions.js';

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const sha = (s: string) => s.repeat(40);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const blob = (s: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(s)}\0`)
    .update(s)
    .digest('hex');
const key = { tenantId: id(1), runId: id(2), expectedHeadSha: sha('a') };
const binding = {
  ...key,
  headSha: key.expectedHeadSha,
  snapshotId: id(3),
  repositoryId: id(4),
  pullNumber: 5,
  app: 'review' as const,
  installationId: id(6),
  githubAppId: 7,
  githubInstallationId: 8,
  githubRepositoryId: 9,
  owner: 'owner',
  repo: 'repo',
};
const baseDocument = {
  schemaVersion: 1,
  app: 'review',
  installationId: 8,
  repositoryId: 9,
  owner: 'owner',
  repo: 'repo',
  pullNumber: 5,
  headSha: sha('a'),
  baseSha: sha('b'),
  mergeBaseSha: sha('c'),
  files: [],
  diff: '',
};
const document = JSON.stringify(baseDocument);
const capture = {
  tenantId: id(1),
  runId: id(2),
  snapshotId: id(3),
  repositoryId: id(4),
  pullNumber: 5,
  headSha: sha('a'),
  app: 'review' as const,
  installationId: id(6),
  githubAppId: 7,
  document,
  contentHash: hash(document),
};
const scope = { baseBranch: 'main', baseSha: sha('b'), repositoryId: id(4), snapshotId: id(3) };
const content = 'schemaVersion: 1\ncustomInstructions: hello\n';
const source = {
  app: 'review' as const,
  installationId: 8,
  repositoryId: 9,
  owner: 'owner',
  repo: 'repo',
  path: '.github/multi-agent-review.yml' as const,
  baseBranch: 'main',
  baseSha: sha('b'),
  blobSha: blob(content),
  content,
};
const headContent = 'schemaVersion: 1\ncustomInstructions: head-only\n';
const config = { schemaVersion: 1 as const, customInstructions: 'hello' };
const bound = {
  configId: id(10),
  blobSha: blob(content),
  configuration: config,
  digest: hash(JSON.stringify(config)),
};
let reader: { read: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
let client: { read: ReturnType<typeof vi.fn> };
function supplyHeadChange(file: SnapshotFile, diff: string) {
  const changed = JSON.stringify({ ...baseDocument, files: [file], diff });
  reader.read.mockResolvedValue({
    binding,
    capture: { ...capture, document: changed, contentHash: hash(changed) },
  });
}
function loader() {
  return createReviewInstructions(
    {} as TenantDatabase,
    reader as unknown as AdmittedCaptureReader,
    client as Pick<BaseConfigClient, 'read'>,
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  reader = { read: vi.fn().mockResolvedValue({ binding, capture }), close: vi.fn() };
  client = { read: vi.fn().mockResolvedValue(source) };
  ports.inspect.mockResolvedValue({ ...scope, bound: null });
  ports.bind.mockResolvedValue({ ...scope, bound });
});
describe('review instructions', () => {
  it('reads and binds the pinned base configuration', async () => {
    await expect(loader().load(key)).resolves.toEqual({
      configId: id(10),
      digest: bound.digest,
      customInstructions: 'hello',
    });
    expect(client.read).toHaveBeenCalledWith({ baseBranch: 'main', baseSha: sha('b') }, undefined);
    expect(ports.bind).toHaveBeenCalledWith(
      key,
      { ...scope, blobSha: source.blobSha, configuration: config },
      undefined,
    );
  });
  it.each([
    {
      label: 'deletion',
      file: {
        filename: source.path,
        status: 'removed',
        sha: source.blobSha,
        additions: 0,
        deletions: 2,
        changes: 2,
        content: null,
      },
      diff: `diff --git a/${source.path} b/${source.path}\n--- a/${source.path}\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-schemaVersion: 1\n-customInstructions: hello\n`,
    },
    {
      label: 'rename',
      file: {
        filename: '.github/renamed.yml',
        status: 'renamed',
        sha: blob(headContent),
        previousFilename: source.path,
        additions: 1,
        deletions: 1,
        changes: 2,
        content: headContent,
      },
      diff: `diff --git a/${source.path} b/.github/renamed.yml\nsimilarity index 50%\nrename from ${source.path}\nrename to .github/renamed.yml\n--- a/${source.path}\n+++ b/.github/renamed.yml\n@@ -1,2 +1,2 @@\n schemaVersion: 1\n-customInstructions: hello\n+customInstructions: head-only\n`,
    },
    {
      label: 'modification',
      file: {
        filename: source.path,
        status: 'modified',
        sha: blob(headContent),
        additions: 1,
        deletions: 1,
        changes: 2,
        content: headContent,
      },
      diff: `diff --git a/${source.path} b/${source.path}\n--- a/${source.path}\n+++ b/${source.path}\n@@ -1,2 +1,2 @@\n schemaVersion: 1\n-customInstructions: hello\n+customInstructions: head-only\n`,
    },
  ])('uses only pinned base policy for a head $label', async ({ file, diff }) => {
    supplyHeadChange(file, diff);
    await expect(loader().load(key)).resolves.toEqual({
      configId: id(10),
      digest: bound.digest,
      customInstructions: 'hello',
    });
    expect(client.read).toHaveBeenCalledOnce();
    expect(client.read).toHaveBeenCalledWith({ baseBranch: 'main', baseSha: sha('b') }, undefined);
    expect(ports.bind).toHaveBeenCalledOnce();
    expect(ports.bind).toHaveBeenCalledWith(
      key,
      { ...scope, blobSha: source.blobSha, configuration: config },
      undefined,
    );
  });
  it('fails closed when a head-only addition has no base policy', async () => {
    const file = {
      filename: source.path,
      status: 'added',
      sha: blob(headContent),
      additions: 2,
      deletions: 0,
      changes: 2,
      content: headContent,
    };
    const diff = `diff --git a/${source.path} b/${source.path}\n--- /dev/null\n+++ b/${source.path}\n@@ -0,0 +1,2 @@\n+schemaVersion: 1\n+customInstructions: head-only\n`;
    supplyHeadChange(file, diff);
    client.read.mockRejectedValue(new Error('missing base path'));
    await expect(loader().load(key)).rejects.toThrow('Review instructions unavailable');
    expect(client.read).toHaveBeenCalledOnce();
    expect(client.read).toHaveBeenCalledWith({ baseBranch: 'main', baseSha: sha('b') }, undefined);
    expect(ports.bind).not.toHaveBeenCalled();
  });
  it('reuses an existing verified binding without a network read', async () => {
    ports.inspect.mockResolvedValue({ ...scope, bound });
    await expect(loader().load(key)).resolves.toMatchObject({
      configId: id(10),
      customInstructions: 'hello',
    });
    expect(client.read).not.toHaveBeenCalled();
    expect(ports.bind).not.toHaveBeenCalled();
  });
  it('fails closed if the admitted base changes while the configuration is fetched', async () => {
    client.read.mockImplementation(async () => {
      ports.bind.mockRejectedValue(new Error('Review configuration base changed'));
      return source;
    });
    await expect(loader().load(key)).rejects.toThrow(/^Review instructions unavailable$/);
    expect(client.read).toHaveBeenCalledWith({ baseBranch: 'main', baseSha: sha('b') }, undefined);
    expect(ports.bind).toHaveBeenCalledOnce();
    expect(ports.bind).toHaveBeenCalledWith(
      key,
      { ...scope, blobSha: source.blobSha, configuration: config },
      undefined,
    );
  });
  it('rejects a conflicting configuration returned by a concurrent binding', async () => {
    ports.bind.mockResolvedValue({ ...scope, bound: { ...bound, blobSha: sha('d') } });
    await expect(loader().load(key)).rejects.toThrow(/^Review instructions unavailable$/);
    expect(ports.bind).toHaveBeenCalledOnce();
  });
  it.each([
    ['installation', { installationId: 99 }],
    ['repository', { repositoryId: 99 }],
    ['owner', { owner: 'other' }],
    ['app', { app: 'planner' }],
    ['path', { path: 'other' }],
    ['branch', { baseBranch: 'other' }],
    ['base', { baseSha: sha('c') }],
    ['blob', { blobSha: sha('c') }],
  ])('rejects mismatched source %s', async (_label, change) => {
    client.read.mockResolvedValue({ ...source, ...change });
    await expect(loader().load(key)).rejects.toThrow('Review instructions unavailable');
    expect(ports.bind).not.toHaveBeenCalled();
  });
  it('rejects policy fields outside the opt-in profile', async () => {
    const policy = 'schemaVersion: 1\nblockingEnabled: true\n';
    client.read.mockResolvedValue({ ...source, content: policy, blobSha: blob(policy) });
    await expect(loader().load(key)).rejects.toThrow('Review instructions unavailable');
    expect(ports.bind).not.toHaveBeenCalled();
  });
  it('does not accept a head edit that removes an agent from unsupported base policy', async () => {
    const basePolicy = 'schemaVersion: 1\nagents: [security]\n';
    const headPolicy = 'schemaVersion: 1\n';
    supplyHeadChange(
      {
        filename: source.path,
        status: 'modified',
        sha: blob(headPolicy),
        additions: 0,
        deletions: 1,
        changes: 1,
        content: headPolicy,
      },
      `diff --git a/${source.path} b/${source.path}\n--- a/${source.path}\n+++ b/${source.path}\n@@ -1,2 +1 @@\n schemaVersion: 1\n-agents: [security]\n`,
    );
    client.read.mockResolvedValue({ ...source, content: basePolicy, blobSha: blob(basePolicy) });

    await expect(loader().load(key)).rejects.toThrow('Review instructions unavailable');
    expect(client.read).toHaveBeenCalledOnce();
    expect(client.read).toHaveBeenCalledWith({ baseBranch: 'main', baseSha: sha('b') }, undefined);
    expect(ports.bind).not.toHaveBeenCalled();

    const headConfig = { schemaVersion: 1 };
    const headBound = {
      ...bound,
      blobSha: blob(headPolicy),
      configuration: headConfig,
      digest: hash(JSON.stringify(headConfig)),
    };
    client.read.mockResolvedValue({ ...source, content: headPolicy, blobSha: blob(headPolicy) });
    ports.bind.mockResolvedValue({ ...scope, bound: headBound });
    await expect(loader().load(key)).resolves.toEqual({
      configId: id(10),
      digest: headBound.digest,
    });
    expect(ports.bind).toHaveBeenCalledOnce();
    expect(ports.bind).toHaveBeenCalledWith(
      key,
      { ...scope, blobSha: blob(headPolicy), configuration: headConfig },
      undefined,
    );
  });
  it('rejects changed capture scope and invalid bound digests', async () => {
    ports.inspect.mockResolvedValue({ ...scope, snapshotId: id(99), bound });
    await expect(loader().load(key)).rejects.toThrow('Review instructions unavailable');
    ports.inspect.mockResolvedValue({ ...scope, bound: { ...bound, digest: 'x'.repeat(64) } });
    await expect(loader().load(key)).rejects.toThrow('Review instructions unavailable');
  });
  it('checks optional expected pull scope before binding', async () => {
    await expect(
      loader().load({ ...key, expectedRepository: 'owner/other', expectedPullRequestNumber: 5 }),
    ).rejects.toThrow('Review instructions unavailable');
    await expect(
      loader().load({ ...key, expectedRepository: 'owner/repo', expectedPullRequestNumber: 6 }),
    ).rejects.toThrow('Review instructions unavailable');
    expect(ports.inspect).not.toHaveBeenCalled();
    await expect(
      loader().load({ ...key, expectedRepository: 'owner/repo', expectedPullRequestNumber: 5 }),
    ).resolves.toMatchObject({ configId: id(10) });
    expect(reader.read).toHaveBeenLastCalledWith(key, undefined);
  });
  it('fails closed on cancellation and hides downstream errors', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(loader().load(key, controller.signal)).rejects.toThrow(
      'Review instructions unavailable',
    );
    expect(reader.read).not.toHaveBeenCalled();
    reader.read.mockRejectedValue(new Error('private details'));
    await expect(loader().load(key)).rejects.toThrow(/^Review instructions unavailable$/);
  });
});
