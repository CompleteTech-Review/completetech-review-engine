import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  loadContextEvidenceSection,
  type ContextEvidenceBinding,
  type TrustedContextEvidenceSource,
} from '../src/context-evidence-source.js';
import {
  resolveSharedPrContextArtifact,
  type SharedPrContextArtifact,
  type SharedPrContextArtifactRepository,
} from '../src/shared-pr-context-artifact.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const binding = {
  tenantId: id(1),
  runId: id(2),
  snapshotId: id(3),
  repositoryId: id(4),
  pullNumber: 1,
  headSha: 'a'.repeat(40),
  app: 'review' as const,
  installationId: id(5),
  githubAppId: 1,
  githubInstallationId: 2,
  githubRepositoryId: 3,
  owner: 'fixture',
  repo: 'evidence',
};
const sectionBinding: ContextEvidenceBinding = {
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
};
const section = (
  items: readonly object[] = [
    { id: 'E-1', summary: 'Observed fact.', provenance: 'local fixture' },
  ],
) => ({
  formatVersion: 1,
  status: 'complete',
  ...sectionBinding,
  sourceId: 'fixture-evidence-v1',
  sourceDigest: 'b'.repeat(64),
  items,
});
const content = 'export const evidence = true;\n';
const file = 'src/evidence.ts';
const blob = createHash('sha1')
  .update(`blob ${Buffer.byteLength(content)}\0`)
  .update(content)
  .digest('hex');
const document = JSON.stringify({
  schemaVersion: 1,
  app: binding.app,
  installationId: binding.githubInstallationId,
  repositoryId: binding.githubRepositoryId,
  owner: binding.owner,
  repo: binding.repo,
  pullNumber: binding.pullNumber,
  headSha: binding.headSha,
  baseSha: 'c'.repeat(40),
  mergeBaseSha: 'd'.repeat(40),
  files: [
    { filename: file, status: 'added', sha: blob, additions: 1, deletions: 0, changes: 1, content },
  ],
  diff: `diff --git a/${file} b/${file}\n+${content}`,
});
const captureBinding = {
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  repositoryId: binding.repositoryId,
  pullNumber: binding.pullNumber,
  headSha: binding.headSha,
  app: binding.app,
  installationId: binding.installationId,
  githubAppId: binding.githubAppId,
};
const sources = {
  capture: { ...captureBinding, document, contentHash: digest(document) },
  auxiliary: {
    symbols: { formatVersion: 1, status: 'unknown', ...sectionBinding },
    requirements: { formatVersion: 1, status: 'unknown', ...sectionBinding },
  },
};
function repository(): SharedPrContextArtifactRepository {
  const entries = new Map<string, Promise<SharedPrContextArtifact>>();
  return {
    async getOrCreate(key, create) {
      const k = JSON.stringify([key.tenantId, key.runId]);
      const existing = entries.get(k);
      if (existing) return existing;
      const pending = Promise.resolve().then(create);
      entries.set(k, pending);
      try {
        return await pending;
      } catch (error) {
        entries.delete(k);
        throw error;
      }
    },
  };
}
function resolve(
  repo: SharedPrContextArtifactRepository,
  evidence?: TrustedContextEvidenceSource,
  signal?: AbortSignal,
) {
  return resolveSharedPrContextArtifact(
    repo,
    { binding, budgetBytes: 8_388_608 },
    async () => ({
      ...sources,
      auxiliary: {
        ...sources.auxiliary,
        evidence: await loadContextEvidenceSection(sectionBinding, evidence, signal),
      },
    }),
    signal,
  );
}
function decoded(artifact: SharedPrContextArtifact) {
  return JSON.parse(artifact.encodedContext.slice('ctr-shared-pr-context-v1\n'.length));
}

describe('trusted pre-stage context evidence source', () => {
  it('resolves omitted authority as explicit unknown and never infers completeness from empty items', async () => {
    const missing = await loadContextEvidenceSection(sectionBinding);
    expect(missing).toEqual({ formatVersion: 1, status: 'unknown', ...sectionBinding });
    const completeEmpty = await loadContextEvidenceSection(sectionBinding, {
      load: async () => section([]),
    });
    expect(completeEmpty).toMatchObject({ status: 'complete', items: [] });
    expect(completeEmpty).toHaveProperty('sourceId');
  });

  it('validates bindings and rejects duplicate evidence ids', async () => {
    const mismatch = { ...section(), tenantId: id(9) };
    await expect(
      loadContextEvidenceSection(sectionBinding, { load: async () => mismatch }),
    ).rejects.toThrow('binding rejected');
    const duplicate = section([
      { id: 'same', summary: 'One.', provenance: 'source' },
      { id: 'same', summary: 'Two.', provenance: 'source' },
    ]);
    await expect(
      loadContextEvidenceSection(sectionBinding, { load: async () => duplicate }),
    ).rejects.toThrow('item rejected');
  });

  it.each([
    ['missing source ID', { ...section(), sourceId: '' }],
    ['bad digest', { ...section(), sourceDigest: 'A'.repeat(64) }],
    ['unexpected fields', { ...section(), extra: true }],
    ['oversized source ID', { ...section(), sourceId: 'x'.repeat(257) }],
  ])('rejects malformed source evidence (%s)', async (_label, invalid) => {
    await expect(
      loadContextEvidenceSection(sectionBinding, { load: async () => invalid }),
    ).rejects.toThrow();
  });

  it('cancels before returning source evidence', async () => {
    const controller = new AbortController();
    const source = {
      load: vi.fn(async (_binding: ContextEvidenceBinding, signal?: AbortSignal) => {
        expect(signal).toBe(controller.signal);
        controller.abort(new Error('evidence load cancelled'));
        return section();
      }),
    };
    await expect(
      loadContextEvidenceSection(sectionBinding, source, controller.signal),
    ).rejects.toThrow('evidence load cancelled');
  });

  it('runs inside artifact creation and replay preserves committed evidence after source changes', async () => {
    const repo = repository();
    const firstSection = section();
    const source = { load: vi.fn(async () => firstSection) };
    const first = await resolve(repo, source);
    const firstEvidence = decoded(first).auxiliary.evidence;
    expect(firstEvidence.status).toBe('complete');
    expect(firstEvidence.items).toEqual(firstSection.items);

    source.load.mockResolvedValueOnce(
      section([{ id: 'E-2', summary: 'Changed.', provenance: 'new source' }]),
    );
    const replay = await resolve(repo, source);
    expect(replay).toEqual(first);
    expect(source.load).toHaveBeenCalledTimes(1);
  });

  it('copies section data before encoding so later source mutation cannot change the result', async () => {
    const mutable = section();
    const artifact = await resolve(repository(), { load: async () => mutable });
    (mutable.items[0] as { summary: string }).summary = 'mutated later';
    expect(decoded(artifact).auxiliary.evidence.items[0].summary).toBe('Observed fact.');
  });
});
