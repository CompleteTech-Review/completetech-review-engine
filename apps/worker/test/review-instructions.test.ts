import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, TenantDatabase } from '@ctr/db';
import type { BaseConfigClient } from '@ctr/github-app';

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
const document = JSON.stringify({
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
});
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
const config = { schemaVersion: 1 as const, customInstructions: 'hello' };
const bound = {
  configId: id(10),
  blobSha: blob(content),
  configuration: config,
  digest: hash(JSON.stringify(config)),
};
let reader: { read: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
let client: { read: ReturnType<typeof vi.fn> };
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
  it('reuses an existing verified binding without a network read', async () => {
    ports.inspect.mockResolvedValue({ ...scope, bound });
    await expect(loader().load(key)).resolves.toMatchObject({
      configId: id(10),
      customInstructions: 'hello',
    });
    expect(client.read).not.toHaveBeenCalled();
    expect(ports.bind).not.toHaveBeenCalled();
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
