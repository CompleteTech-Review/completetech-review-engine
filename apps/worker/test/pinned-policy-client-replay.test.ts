import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyChangedAreas, evaluateRoutingFloor } from '@ctr/core';
import { createBaseConfigClient, type InstallationBinding } from '@ctr/github-app';
import { BASE_POLICY_PATH, resolveBasePolicy } from '../src/resolve-base-policy.js';

const binding: InstallationBinding = {
  app: 'review',
  installationId: 101,
  repositoryId: 202,
  owner: 'acme',
  repo: 'widget',
};
const branch = 'main';
const firstBase = 'b'.repeat(40);
const secondBase = 'c'.repeat(40);
const prHead = 'a'.repeat(40);
const rootTree = 'd'.repeat(40);
const configTree = 'e'.repeat(40);
const requiredAgent = 'base-required-specialist';
const firstContent = `schemaVersion: 1\nagents:\n  - ${requiredAgent}\n`;
const secondContent = `schemaVersion: 1\nagents:\n  - ${requiredAgent}\n  - second-base-agent\n`;
const headContent = 'schemaVersion: 1\nagents:\n  - head-only-agent\n';
const sha = (content: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
const blob = (content: string) => ({
  type: 'file',
  path: BASE_POLICY_PATH,
  sha: sha(content),
  size: Buffer.byteLength(content),
  encoding: 'base64',
  content: Buffer.from(content).toString('base64'),
});

let dir: string;
let requests: string[];
let movingBranch: string;
let filesByCommit: Map<string, string>;
let missingCommits: Set<string>;
let invalidBlobCommits: Set<string>;
const commitFor = (requested: string) => {
  if (requested === branch) return movingBranch;
  return requested;
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'pinned-policy-replay-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'fixture.pem'), key);
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', join(dir, 'fixture.pem'));
  requests = [];
  movingBranch = firstBase;
  filesByCommit = new Map([
    [firstBase, firstContent],
    [secondBase, secondContent],
    [prHead, headContent],
  ]);
  missingCommits = new Set();
  invalidBlobCommits = new Set();
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (init?.method === 'POST') {
      return Response.json(
        {
          token: 'synthetic-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { contents: 'read' },
          repositories: [{ id: binding.repositoryId }],
        },
        { status: 201 },
      );
    }
    const prefix = '/repos/acme/widget/git/';
    if (!url.pathname.startsWith(prefix)) throw new Error(`Unexpected request ${url.pathname}`);
    const [kind, requested] = url.pathname.slice(prefix.length).split('/');
    const commit = kind === 'commits' ? commitFor(requested!) : undefined;
    if (kind === 'commits') {
      if (missingCommits.has(commit!))
        return Response.json({ message: 'Not Found' }, { status: 404 });
      return Response.json({ sha: commit, tree: { sha: rootTree } });
    }
    if (kind === 'trees' && requested === rootTree) {
      return Response.json({
        sha: rootTree,
        truncated: false,
        tree: [{ path: '.github', mode: '040000', type: 'tree', sha: configTree }],
      });
    }
    if (kind === 'trees' && requested === configTree) {
      const content = activeContent;
      if (content === undefined || missingCommits.has(activeCommit)) {
        return Response.json({ sha: configTree, truncated: false, tree: [] });
      }
      return Response.json({
        sha: configTree,
        truncated: false,
        tree: [{ path: 'multi-agent-review.yml', mode: '100644', type: 'blob', sha: sha(content) }],
      });
    }
    if (kind === 'blobs') {
      const content = activeContent;
      if (content === undefined) return Response.json({ message: 'Not Found' }, { status: 404 });
      const entry = blob(content);
      return Response.json(
        invalidBlobCommits.has(activeCommit) ? { ...entry, content: '!!!!' } : entry,
      );
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  });
});

let activeCommit = '';
let activeContent: string | undefined;

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function clientFor(commit: string) {
  activeCommit = commit;
  activeContent = filesByCommit.get(commit);
  return createBaseConfigClient(binding);
}

describe('pinned base policy through the public config client', () => {
  it('replays an old pin after the branch moves and resolves a newer pin against its own blob', async () => {
    const firstClient = clientFor(firstBase);
    const firstSource = await firstClient.read({ baseBranch: branch, baseSha: firstBase });
    firstClient.close();

    movingBranch = secondBase;
    const replayClient = clientFor(firstBase);
    const replaySource = await replayClient.read({ baseBranch: branch, baseSha: firstBase });
    replayClient.close();

    const secondClient = clientFor(secondBase);
    const secondSource = await secondClient.read({ baseBranch: branch, baseSha: secondBase });
    secondClient.close();

    const resolve = (source: typeof firstSource) =>
      resolveBasePolicy({
        binding,
        baseBranch: branch,
        baseSha: source.baseSha,
        inheritedLayers: [],
        client: { read: async () => source },
      });
    const first = await resolve(firstSource);
    const replay = await resolve(replaySource);
    const second = await resolve(secondSource);
    const routing = (resolved: typeof first) =>
      evaluateRoutingFloor({
        classification: classifyChangedAreas(['src/ordinary-change.ts']),
        context: { labels: [], risk: 'low' },
        conditions: {},
        policy: { mandatoryAgents: resolved.policy.values.mandatoryAgents },
      }).mandatoryAgents;

    expect(requests.filter((request) => request.includes('/commits/'))).toEqual([
      `GET /repos/acme/widget/git/commits/${firstBase}`,
      `GET /repos/acme/widget/git/commits/${firstBase}`,
      `GET /repos/acme/widget/git/commits/${secondBase}`,
    ]);
    expect([firstSource, replaySource, secondSource]).toEqual([
      {
        ...binding,
        baseBranch: branch,
        baseSha: firstBase,
        path: BASE_POLICY_PATH,
        blobSha: sha(firstContent),
        content: firstContent,
      },
      {
        ...binding,
        baseBranch: branch,
        baseSha: firstBase,
        path: BASE_POLICY_PATH,
        blobSha: sha(firstContent),
        content: firstContent,
      },
      {
        ...binding,
        baseBranch: branch,
        baseSha: secondBase,
        path: BASE_POLICY_PATH,
        blobSha: sha(secondContent),
        content: secondContent,
      },
    ]);
    expect(
      [first, replay, second].map(({ binding: provenance, policy }) => ({
        provenance,
        layers: policy.layers,
        mandatoryAgents: policy.values.mandatoryAgents,
      })),
    ).toEqual([
      {
        provenance: {
          ...binding,
          baseBranch: branch,
          baseSha: firstBase,
          path: BASE_POLICY_PATH,
          blobSha: sha(firstContent),
        },
        layers: [{ scope: 'repository', version: sha(firstContent) }],
        mandatoryAgents: [requiredAgent],
      },
      {
        provenance: {
          ...binding,
          baseBranch: branch,
          baseSha: firstBase,
          path: BASE_POLICY_PATH,
          blobSha: sha(firstContent),
        },
        layers: [{ scope: 'repository', version: sha(firstContent) }],
        mandatoryAgents: [requiredAgent],
      },
      {
        provenance: {
          ...binding,
          baseBranch: branch,
          baseSha: secondBase,
          path: BASE_POLICY_PATH,
          blobSha: sha(secondContent),
        },
        layers: [{ scope: 'repository', version: sha(secondContent) }],
        mandatoryAgents: [requiredAgent, 'second-base-agent'],
      },
    ]);
    expect(routing(first)).toEqual([requiredAgent, 'clean-code']);
    expect(routing(replay)).toEqual([requiredAgent, 'clean-code']);
    expect(routing(second)).toEqual([requiredAgent, 'clean-code', 'second-base-agent']);
    expect(headContent).toContain('head-only-agent');
    expect(first.policy.values.mandatoryAgents).not.toContain('head-only-agent');
  });

  it.each([
    ['invalid pinned blob', 'invalid'],
    ['missing pinned file', 'missing'],
  ] as const)('fails closed for an %s without head or branch fallback', async (_label, failure) => {
    const pinned = firstBase;
    if (failure === 'invalid') invalidBlobCommits.add(pinned);
    if (failure === 'missing') filesByCommit.delete(pinned);
    movingBranch = secondBase;
    const client = clientFor(pinned);
    await expect(client.read({ baseBranch: branch, baseSha: pinned })).rejects.toBeDefined();
    client.close();
    expect(requests.some((request) => request.includes(prHead))).toBe(false);
    expect(requests.some((request) => request.endsWith(`/commits/${branch}`))).toBe(false);
    expect(requests).toContain(`GET /repos/acme/widget/git/commits/${pinned}`);
  });
});
