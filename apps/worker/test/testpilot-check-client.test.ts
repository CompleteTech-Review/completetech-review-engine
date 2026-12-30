import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';

const head = 'a'.repeat(40);
const foreignHead = 'b'.repeat(40);
const binding = {
  app: 'review' as const,
  appId: 900,
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
const evidenceBinding = {
  installationId: binding.installationId,
  repositoryId: binding.repositoryId,
  repository: `${binding.owner}/${binding.repo}`,
  head,
};
const changes = [{ path: 'src/a.ts', lines: [{ start: 1, end: 5 }] }];
let dir: string;
let keyPath: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'testpilot-check-client-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  keyPath = join(dir, 'key.pem');
  await writeFile(keyPath, key);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const coverageReport = (testId: string, lines: string) => ({
  binding: { repository: evidenceBinding.repository, head },
  testId,
  attribution: 'per-test' as const,
  format: 'lcov' as const,
  provenance: { toolName: 'offline-fixture', toolVersion: '1', tier: 1 as const },
  bytes: Buffer.from(`SF:src/a.ts\n${lines}\nend_of_record\n`),
});
const coverage = {
  binding: evidenceBinding,
  reports: [coverageReport('unit:alpha', 'DA:1,1\nDA:2,0'), coverageReport('unit:beta', 'DA:3,1')],
};

function setup(pageTwo: 'success' | 'http-error' | 'foreign-head' = 'success') {
  const requests: string[] = [];
  const transport: typeof fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url.pathname + url.search);
    if (url.pathname === '/app/installations/42/access_tokens')
      return Response.json(
        {
          token: 'synthetic-token',
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          permissions: { checks: 'read' },
          repositories: [{ id: binding.repositoryId }],
        },
        { status: 201 },
      );

    const page = Number(url.searchParams.get('page'));
    if (page === 2 && pageTwo === 'http-error') return new Response('{}', { status: 503 });
    const runs =
      page === 1
        ? Array.from({ length: 100 }, (_, index) => ({
            id: index + 1,
            app: { id: index % 2 === 0 ? 88 : 99 },
            name: `check ${index + 1}`,
            head_sha: head,
            status: 'completed',
            conclusion: 'success',
          }))
        : [
            {
              id: 101,
              app: { id: 99 },
              name: 'pending integration',
              head_sha: pageTwo === 'foreign-head' ? foreignHead : head,
              status: 'pending',
              conclusion: null,
            },
          ];
    return Response.json({ total_count: 101, check_runs: runs });
  };
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'Iv1.test');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);
  vi.stubGlobal('fetch', transport);
  const client = createCheckRunClient(binding);
  return { client, requests };
}

describe('TestPilot assembly with the real head check inventory reader', () => {
  it('assembles all pages and independent coverage through a local transport', async () => {
    const { client, requests } = setup();
    const result = await assembleTestpilotHeadEvidence(evidenceBinding, changes, {
      checks: (requestedHead) => client.listHeadCheckRuns!(requestedHead),
      coverage: async () => coverage,
    });

    expect(result.checks.status).toBe('available');
    if (result.checks.status !== 'available') throw Error('check inventory unavailable');
    expect(result.checks.runs).toHaveLength(101);
    expect(result.checks.runs[0]).toMatchObject({ id: 1, appId: 88, headSha: head });
    expect(result.checks.runs[100]).toMatchObject({
      id: 101,
      appId: 99,
      status: 'pending',
      conclusion: null,
      headSha: head,
    });
    expect(new Set(result.checks.runs.map((run) => run.appId))).toEqual(new Set([88, 99]));
    expect(result.coverage.status).toBe('available');
    if (result.coverage.status !== 'available') throw Error('coverage unavailable');
    expect(result.coverage.summary).toEqual({ changedLines: 5, coveredLines: 2 });
    expect(result.coverage.files[0]?.ranges).toEqual([
      { start: 1, end: 1, kind: 'covered', testIds: ['unit:alpha'] },
      { start: 2, end: 2, kind: 'unknown', testIds: [] },
      { start: 3, end: 3, kind: 'covered', testIds: ['unit:beta'] },
      { start: 4, end: 5, kind: 'not_instrumented', testIds: [] },
    ]);
    expect(requests.filter((path) => path.includes('/check-runs?'))).toEqual([
      `/repos/owner/repo/commits/${head}/check-runs?filter=all&per_page=100&page=1`,
      `/repos/owner/repo/commits/${head}/check-runs?filter=all&per_page=100&page=2`,
    ]);
    expect(requests.every((path) => path.startsWith('/app/') || path.startsWith('/repos/'))).toBe(
      true,
    );
  });

  it.each(['http-error', 'foreign-head'] as const)(
    'does not publish a partial inventory when page two has %s, while retaining coverage',
    async (failure) => {
      const { client } = setup(failure);
      const result = await assembleTestpilotHeadEvidence(evidenceBinding, changes, {
        checks: (requestedHead) => client.listHeadCheckRuns!(requestedHead),
        coverage: async () => coverage,
      });

      expect(result.checks).toEqual({ status: 'unavailable', reason: 'source_unavailable' });
      expect(result.coverage.status).toBe('available');
      if (result.coverage.status !== 'available') throw Error('coverage unavailable');
      expect(result.coverage.files[0]?.ranges).toContainEqual({
        start: 2,
        end: 2,
        kind: 'unknown',
        testIds: [],
      });
      expect(result.coverage.summary).toEqual({ changedLines: 5, coveredLines: 2 });
    },
  );
});
