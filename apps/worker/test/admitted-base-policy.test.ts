import { createHash } from 'node:crypto';
import {
  classifyChangedAreas,
  evaluateRoutingFloor,
  type PolicyLayer,
  type RepositoryPolicy,
} from '@ctr/core';
import type { AdmittedCaptureRead, AdmittedCaptureReader, openReviewConfigStore } from '@ctr/db';
import type { BaseConfigClient } from '@ctr/github-app';
import { describe, expect, it, vi } from 'vitest';
import { resolveAdmittedBasePolicy } from '../src/admitted-base-policy.js';
import { BASE_POLICY_PATH } from '../src/resolve-base-policy.js';
import { createScannerSpecialistHandlers } from '../src/scanner-specialist-dispatch.js';

type Store = ReturnType<typeof openReviewConfigStore>;
type Inspection = Awaited<ReturnType<Store['inspect']>>;
const id = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const blob = (text: string) =>
  createHash('sha1')
    .update('blob ' + Buffer.byteLength(text) + '\0')
    .update(text)
    .digest('hex');
const key = { tenantId: id(1), runId: id(2), expectedHeadSha: 'a'.repeat(40) };
const base = { baseBranch: 'release/v1', baseSha: 'b'.repeat(40) };
const scope = { ...base, repositoryId: id(3), snapshotId: id(4) };
const github = {
  app: 'review' as const,
  installationId: 10,
  repositoryId: 11,
  owner: 'org',
  repo: 'project',
};
const identity = {
  tenantId: key.tenantId,
  runId: key.runId,
  snapshotId: scope.snapshotId,
  repositoryId: scope.repositoryId,
  pullNumber: 12,
  headSha: key.expectedHeadSha,
  app: github.app,
  installationId: id(5),
  githubAppId: 13,
};
const binding = {
  ...identity,
  githubInstallationId: github.installationId,
  githubRepositoryId: github.repositoryId,
  owner: github.owner,
  repo: github.repo,
};

const yaml = [
  'schemaVersion: 1',
  'agents: [base-specialist]',
  'paths: { include: ["src/**"], exclude: [] }',
  'thresholds: { minimumConfidence: 0.9 }',
  'preset: { key: balanced, version: 1.0.0 }',
  'customInstructions: Check documentation',
  '',
].join('\n');
const head = yaml.replace('agents: [base-specialist]\n', '');
const configuration: RepositoryPolicy = {
  schemaVersion: 1,
  agents: ['base-specialist'],
  paths: { include: ['src/**'], exclude: [] },
  thresholds: { minimumConfidence: 0.9 },
  preset: { key: 'balanced', version: '1.0.0' },
  customInstructions: 'Check documentation',
};
const source = {
  ...github,
  ...base,
  path: BASE_POLICY_PATH,
  content: yaml,
  blobSha: blob(yaml),
} as const;
const bound = {
  configId: id(6),
  blobSha: source.blobSha,
  configuration,
  digest: hash(JSON.stringify(configuration)),
};
const unavailable = /^Admitted base policy unavailable$/;

function admitted(overrides = {}): AdmittedCaptureRead {
  const document = JSON.stringify({
    schemaVersion: 1,
    ...github,
    pullNumber: identity.pullNumber,
    headSha: identity.headSha,
    baseSha: base.baseSha,
    mergeBaseSha: 'c'.repeat(40),
    files: [
      {
        filename: BASE_POLICY_PATH,
        status: 'modified',
        sha: blob(head),
        additions: 0,
        deletions: 1,
        changes: 1,
        content: head,
      },
    ],
    diff: `diff --git a/${BASE_POLICY_PATH} b/${BASE_POLICY_PATH}
--- a/${BASE_POLICY_PATH}
+++ b/${BASE_POLICY_PATH}
@@ -1,3 +1,2 @@
 schemaVersion: 1
-agents: [base-specialist]
 paths: { include: ["src/**"], exclude: [] }
`,
    ...overrides,
  });
  return {
    binding: { ...binding },
    capture: { ...identity, document, contentHash: hash(document) },
  };
}

function ports() {
  const capture = admitted();
  const reader = { read: vi.fn<AdmittedCaptureReader['read']>().mockResolvedValue(capture) };
  const client = { read: vi.fn<BaseConfigClient['read']>().mockResolvedValue(source) };
  let retained: Inspection['bound'] = null;
  const store = {
    inspect: vi.fn<Store['inspect']>(async () => ({ ...scope, bound: retained })),
    bind: vi.fn<Store['bind']>(async (_, { blobSha, configuration }) => {
      retained ??= {
        configId: id(6),
        blobSha,
        configuration,
        digest: hash(JSON.stringify(configuration)),
      };
      return { ...scope, bound: retained };
    }),
  };
  const inheritedLayers: PolicyLayer[] = [
    { scope: 'organization', version: 'org-1', values: { requireVerifier: true } },
  ];
  return { key: { ...key }, reader, store, client, inheritedLayers };
}

describe('admitted base policy', () => {
  it('binds the full base file and runs the specialist removed by the proposed head', async () => {
    const input = ports();
    const signal = new AbortController().signal;
    const result = await resolveAdmittedBasePolicy({ ...input, signal });
    expect(input.reader.read).toHaveBeenCalledWith(key, signal);
    expect(input.store.inspect).toHaveBeenCalledExactlyOnceWith(key, signal);
    expect(input.client.read).toHaveBeenCalledExactlyOnceWith(base, signal);
    expect(input.store.bind).toHaveBeenCalledExactlyOnceWith(
      key,
      { ...scope, blobSha: source.blobSha, configuration },
      signal,
    );
    expect(result).toMatchObject({
      configId: bound.configId,
      digest: bound.digest,
      configuration,
      binding: { ...github, ...base, path: BASE_POLICY_PATH, blobSha: source.blobSha },
      policy: {
        values: {
          mandatoryAgents: ['base-specialist'],
          minimumConfidence: 0.9,
          requireVerifier: true,
        },
        layers: [
          { scope: 'organization', version: 'org-1' },
          { scope: 'repository', version: source.blobSha },
        ],
      },
    });

    const route = (mandatoryAgents: string[]) =>
      evaluateRoutingFloor({
        classification: classifyChangedAreas([BASE_POLICY_PATH]),
        context: { labels: [], risk: 'low' },
        conditions: {},
        policy: { mandatoryAgents },
      }).mandatoryAgents;
    expect(route([])).not.toContain('base-specialist');
    const review = vi.fn(({ agent, head }) => ({ agent, head, manifestVersion: '1.0.0' }));
    const handlers = createScannerSpecialistHandlers({
      head: key.expectedHeadSha,
      inventory: { scanners: [], agents: [{ key: 'base-specialist', manifestVersion: '1.0.0' }] },
      scan: vi.fn(),
      review,
    });
    for (const agent of route(result.policy.values.mandatoryAgents)) {
      if (!result.policy.values.mandatoryAgents.includes(agent)) continue;
      await handlers.specialist_agent!({
        node: {
          id: 'review',
          type: 'specialist_agent',
          dependsOn: [],
          config: { agent, manifestVersion: '1.0.0', timeoutMs: 1000, maxCostMicrousd: 10 },
        },
        dependencies: {},
      });
    }
    expect(review).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        agent: 'base-specialist',
        head: key.expectedHeadSha,
      }),
    );
  });

  it('replays the verified file against current constraints without another fetch or write', async () => {
    const input = ports();
    const first = await resolveAdmittedBasePolicy(input);
    first.configuration.agents?.pop();
    input.inheritedLayers[0] = {
      scope: 'organization',
      version: 'org-2',
      values: { maxReviewUnits: 4 },
    };
    const replay = await resolveAdmittedBasePolicy(input);
    expect(replay).toMatchObject({
      configId: bound.configId,
      digest: bound.digest,
      configuration,
      binding: first.binding,
      policy: {
        values: { mandatoryAgents: ['base-specialist'], maxReviewUnits: 4, requireVerifier: false },
        layers: [
          { scope: 'organization', version: 'org-2' },
          { scope: 'repository', version: source.blobSha },
        ],
      },
    });
    input.inheritedLayers[0]!.values.mandatoryAgents = ['other'];
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.store.inspect).toHaveBeenCalledTimes(3);
    expect(input.client.read).toHaveBeenCalledOnce();
    expect(input.store.bind).toHaveBeenCalledOnce();
  });

  it('owns the run key and nested inherited constraints before the first await', async () => {
    const input = ports();
    const agents = ['other'];
    input.inheritedLayers[0]!.values.mandatoryAgents = agents;
    const pending = resolveAdmittedBasePolicy(input);
    input.key.runId = id(99);
    agents.pop();
    await expect(pending).rejects.toThrow(unavailable);
    expect(input.store.inspect).toHaveBeenCalledWith(key, undefined);
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it('rejects invalid run and policy inputs before reading the capture', async () => {
    const input = ports();
    await expect(
      resolveAdmittedBasePolicy({ ...input, key: { ...key, runId: '' } }),
    ).rejects.toThrow(unavailable);
    const org = input.inheritedLayers[0]!;
    await expect(
      resolveAdmittedBasePolicy({ ...input, inheritedLayers: [org, org] }),
    ).rejects.toThrow(unavailable);
    await expect(
      resolveAdmittedBasePolicy({ ...input, inheritedLayers: [{ ...org, scope: 'repository' }] }),
    ).rejects.toThrow(unavailable);
    expect(input.reader.read).not.toHaveBeenCalled();
    expect(input.store.inspect).not.toHaveBeenCalled();
    expect(input.client.read).not.toHaveBeenCalled();
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it.each([{ tenantId: id(9) }, { runId: id(9) }, { expectedHeadSha: 'f'.repeat(40) }])(
    'denies a mismatched run key %o before inspection',
    async (change) => {
      const input = ports();
      await expect(
        resolveAdmittedBasePolicy({ ...input, key: { ...key, ...change } }),
      ).rejects.toThrow(unavailable);
      expect(input.store.inspect).not.toHaveBeenCalled();
      expect(input.client.read).not.toHaveBeenCalled();
      expect(input.store.bind).not.toHaveBeenCalled();
    },
  );

  it.each([
    { ...admitted(), binding: { ...binding, installationId: id(99) } },
    { ...admitted(), capture: { ...admitted().capture, contentHash: hash('different') } },
    admitted({ app: 'planner' }),
    admitted({ repositoryId: 99 }),
    admitted({ owner: 'other' }),
    admitted({ installationId: 99 }),
    admitted({ headSha: base.baseSha }),
    admitted({ baseSha: '' }),
  ])('denies inconsistent capture %# before inspection', async (capture) => {
    const input = ports();
    input.reader.read.mockResolvedValue(capture);
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.store.inspect).not.toHaveBeenCalled();
    expect(input.client.read).not.toHaveBeenCalled();
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it.each([
    { baseBranch: '' },
    { baseSha: key.expectedHeadSha },
    { snapshotId: id(99) },
    { repositoryId: id(99) },
  ])('rejects invalid inspected scope %o before fetching', async (change) => {
    const input = ports();
    input.store.inspect.mockResolvedValue({ ...scope, ...change, bound: null });
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.client.read).not.toHaveBeenCalled();
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it.each([
    { repositoryId: 99 },
    { baseSha: key.expectedHeadSha },
    { blobSha: blob(head) },
    { content: 'schemaVersion: 2', blobSha: blob('schemaVersion: 2') },
    {
      content: 'schemaVersion: 1\nschemaVersion: 1',
      blobSha: blob('schemaVersion: 1\nschemaVersion: 1'),
    },
  ])('rejects a mismatched source or invalid YAML %# without binding', async (change) => {
    const input = ports();
    input.client.read.mockResolvedValue({ ...source, ...change });
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it('uses a single snapshot of inspection provenance', async () => {
    const input = ports();
    let reads = 0;
    input.store.inspect.mockResolvedValue({
      ...scope,
      bound: null,
      get baseSha() {
        return ++reads === 1 ? key.expectedHeadSha : base.baseSha;
      },
    });
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.client.read).not.toHaveBeenCalled();
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it('rejects a capture replaced in place during acquisition before binding', async () => {
    const input = ports();
    const current = admitted();
    input.reader.read.mockResolvedValue(current);
    input.client.read.mockImplementation(async () => {
      Object.assign(current, admitted({ diff: 'changed' }));
      return source;
    });
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it.each([
    { baseBranch: 'other' },
    { baseSha: key.expectedHeadSha },
    { snapshotId: id(9) },
    { repositoryId: id(9) },
    { bound: { ...bound, blobSha: blob(head) } },
    { bound: { ...bound, digest: hash('other') } },
  ])('rejects a conflicting bind response %#', async (change) => {
    const input = ports();
    input.store.bind.mockResolvedValue({ ...scope, bound, ...change });
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.store.bind).toHaveBeenCalledOnce();
  });

  it('accepts matching concurrent binds and refuses a different blob for the same parsed file', async () => {
    const input = ports();
    const other = yaml + '# same policy, different bytes';
    const competing = ports();
    competing.client.read.mockResolvedValue({ ...source, content: other, blobSha: blob(other) });

    const results = await Promise.allSettled([
      resolveAdmittedBasePolicy(input),
      resolveAdmittedBasePolicy({ ...ports(), store: input.store }),
      resolveAdmittedBasePolicy({ ...competing, store: input.store }),
    ]);
    expect(input.store.bind).toHaveBeenCalledTimes(3);
    expect(results).toMatchObject([
      {
        status: 'fulfilled',
        value: { configId: bound.configId, binding: { blobSha: source.blobSha } },
      },
      {
        status: 'fulfilled',
        value: { configId: bound.configId, binding: { blobSha: source.blobSha } },
      },
      { status: 'rejected', reason: new Error('Admitted base policy unavailable') },
    ]);
  });

  it('rejects a competing configuration even with the expected blob and a valid digest', async () => {
    const input = ports();
    input.store.bind.mockImplementation(async (_, candidate) => {
      candidate.configuration.agents = ['other'];
      return {
        ...scope,
        bound: {
          ...bound,
          configuration: candidate.configuration,
          digest: hash(JSON.stringify(candidate.configuration)),
        },
      };
    });
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
  });

  it.each([
    { configId: '' },
    { blobSha: '' },
    { digest: hash('wrong') },
    {
      configuration: { schemaVersion: 1 as const, extra: true },
      digest: hash('{"schemaVersion":1,"extra":true}'),
    },
    {
      configuration: { agents: ['a'], schemaVersion: 1 as const },
      digest: hash('{"agents":["a"],"schemaVersion":1}'),
    },
  ])('never reacquires or returns an invalid replay %#', async (change) => {
    const input = ports();
    input.store.inspect.mockResolvedValue({ ...scope, bound: { ...bound, ...change } });
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.client.read).not.toHaveBeenCalled();
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it('refuses replay when the capture is no longer available after inspection', async () => {
    const input = ports();
    input.store.inspect.mockResolvedValue({ ...scope, bound });
    input.reader.read
      .mockResolvedValueOnce(admitted())
      .mockRejectedValueOnce(new Error('suspended'));
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.client.read).not.toHaveBeenCalled();
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it('returns no policy if cancelled while the store commits', async () => {
    const input = ports();
    const controller = new AbortController();
    input.store.bind.mockImplementation(async () => {
      controller.abort();
      return { ...scope, bound };
    });
    await expect(
      resolveAdmittedBasePolicy({ ...input, signal: controller.signal }),
    ).rejects.toThrow(unavailable);
    expect(input.store.bind).toHaveBeenCalledOnce();
  });

  it('cancels during acquisition even when the client returns a valid source', async () => {
    const input = ports();
    const controller = new AbortController();
    input.client.read.mockImplementation(async () => {
      controller.abort();
      return source;
    });
    await expect(
      resolveAdmittedBasePolicy({ ...input, signal: controller.signal }),
    ).rejects.toThrow(unavailable);
    expect(input.client.read).toHaveBeenCalledExactlyOnceWith(base, controller.signal);
    expect(input.store.bind).not.toHaveBeenCalled();
  });

  it('does no work when already cancelled and suppresses downstream details', async () => {
    const input = ports();
    await expect(
      resolveAdmittedBasePolicy({ ...input, signal: AbortSignal.abort() }),
    ).rejects.toThrow(unavailable);
    expect(input.reader.read).not.toHaveBeenCalled();
    input.client.read.mockRejectedValue(new Error('private repository details'));
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
    expect(input.store.bind).not.toHaveBeenCalled();
    input.client.read.mockResolvedValue(source);
    input.store.bind.mockRejectedValue(new Error('stale run details'));
    await expect(resolveAdmittedBasePolicy(input)).rejects.toThrow(unavailable);
  });
});
