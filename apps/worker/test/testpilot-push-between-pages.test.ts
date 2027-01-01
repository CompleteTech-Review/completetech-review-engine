import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import type { TestCoverageReport } from '@ctr/evidence';
import {
  assembleCurrentTestpilotHeadEvidence,
  type TestpilotPullRequestBinding,
} from '../src/testpilot-current-head.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const identity = {
  app: 'review' as const,
  appId: 900,
  installationId: 42,
  repositoryId: 123,
  owner: 'owner',
  repo: 'repo',
};
const binding = (head: string): TestpilotPullRequestBinding => ({
  installationId: identity.installationId,
  repositoryId: identity.repositoryId,
  repository: `${identity.owner}/${identity.repo}`,
  pullRequestNumber: 17,
  head,
});
const changes = [{ path: 'src/shared.ts', lines: [{ start: 1, end: 4 }] }];
let tempDir: string;
let keyPath: string;

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'testpilot-push-pages-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  keyPath = join(tempDir, 'key.pem');
  await writeFile(keyPath, key);
});

afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function report(testId: string, head: string, data: string): TestCoverageReport {
  return {
    binding: { repository: `${identity.owner}/${identity.repo}`, head },
    testId,
    attribution: 'per-test',
    format: 'lcov',
    provenance: { toolName: 'offline-fixture', toolVersion: '1', tier: 1 },
    bytes: Buffer.from(`SF:src/shared.ts\n${data}\nend_of_record\n`),
  };
}

function checkRun(id: number, head: string, conclusion: string) {
  return {
    id,
    app: { id: 88 },
    name: `${head === HEAD_A ? 'old-private' : 'new-public'} check ${id}`,
    head_sha: head,
    status: 'completed',
    conclusion,
  };
}

function setupTransport(respond: (head: string, page: number) => Promise<Response> | Response) {
  const checkRequests: string[] = [];
  const transport: typeof fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === `/app/installations/${identity.installationId}/access_tokens`)
      return Response.json(
        {
          token: 'offline-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'read' },
          repositories: [{ id: identity.repositoryId }],
        },
        { status: 201 },
      );
    const match = url.pathname.match(/\/commits\/([a-f0-9]{40})\/check-runs$/u);
    if (!match) return new Response('{}', { status: 404 });
    const head = match[1]!;
    const page = Number(url.searchParams.get('page'));
    checkRequests.push(url.pathname + url.search);
    return respond(head, page);
  };
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'Iv1.test');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);
  vi.stubGlobal('fetch', transport);
  const client = createCheckRunClient(identity);
  return { client, checkRequests };
}

const page = (runs: ReturnType<typeof checkRun>[]) =>
  Response.json({ total_count: 101, check_runs: runs });

describe('TestPilot current-head collection across Checks pagination', () => {
  it('withholds the old projection after a push, then returns only new-head evidence', async () => {
    const pageTwoEntered = deferred<void>();
    const releaseOldPageTwo = deferred<Response>();
    const { client, checkRequests } = setupTransport((head, pageNumber) => {
      if (head === HEAD_A && pageNumber === 2) {
        pageTwoEntered.resolve();
        return releaseOldPageTwo.promise;
      }
      if (pageNumber === 1)
        return page(
          Array.from({ length: 100 }, (_, index) => checkRun(index + 1, head, 'success')),
        );
      return page([checkRun(101, head, head === HEAD_A ? 'failure' : 'neutral')]);
    });

    let current = binding(HEAD_A);
    let coverageCalls = 0;
    const oldReports = [report('old-secret-test', HEAD_A, 'DA:1,1\nDA:2,0')];
    const newReports = [
      report('new-alpha', HEAD_B, 'DA:1,1\nDA:2,1'),
      report('new-beta', HEAD_B, 'DA:2,1\nDA:4,1'),
    ];
    const sources = {
      checks: (head: string) => client.listHeadCheckRuns!(head),
      coverage: async () => {
        coverageCalls++;
        const head = coverageCalls === 1 ? HEAD_A : HEAD_B;
        return {
          binding: {
            installationId: identity.installationId,
            repositoryId: identity.repositoryId,
            repository: `${identity.owner}/${identity.repo}`,
            head,
          },
          reports: head === HEAD_A ? oldReports : newReports,
        };
      },
    };
    const readCurrentHead = async () => current;

    const oldPending = assembleCurrentTestpilotHeadEvidence(
      binding(HEAD_A),
      changes,
      sources,
      readCurrentHead,
    );
    await pageTwoEntered.promise;
    current = binding(HEAD_B);
    releaseOldPageTwo.resolve(page([checkRun(101, HEAD_A, 'failure')]));
    const oldResult = await oldPending;

    expect(oldResult).toEqual({
      status: 'withheld',
      binding: binding(HEAD_A),
      reason: 'head_moved',
      evidenceLevel: 'model_inferred',
    });
    const withheldText = JSON.stringify(oldResult);
    expect(withheldText).not.toContain('old-secret-test');
    expect(withheldText).not.toContain('old-private');
    expect(withheldText).not.toContain('101');
    expect(withheldText).not.toContain('failure');

    const newResult = await assembleCurrentTestpilotHeadEvidence(
      binding(HEAD_B),
      changes,
      sources,
      readCurrentHead,
    );
    expect(newResult.status).toBe('current');
    if (newResult.status !== 'current') throw new Error('expected new-head evidence');
    expect(newResult.evidenceLevel).toBe('model_inferred');
    expect(newResult.evidence.checks).toMatchObject({
      status: 'available',
      runs: expect.arrayContaining([
        expect.objectContaining({ headSha: HEAD_B, conclusion: 'neutral' }),
      ]),
    });
    expect(
      newResult.evidence.checks.status === 'available' &&
        newResult.evidence.checks.runs.every((run) => run.headSha === HEAD_B),
    ).toBe(true);
    expect(newResult.evidence.coverage).toEqual({
      status: 'available',
      summary: { changedLines: 4, coveredLines: 3 },
      files: [
        {
          path: 'src/shared.ts',
          ranges: [
            { start: 1, end: 1, kind: 'covered', testIds: ['new-alpha'] },
            { start: 2, end: 2, kind: 'covered', testIds: ['new-alpha', 'new-beta'] },
            { start: 3, end: 3, kind: 'not_instrumented', testIds: [] },
            { start: 4, end: 4, kind: 'covered', testIds: ['new-beta'] },
          ],
        },
      ],
    });
    const returnedText = JSON.stringify(newResult);
    expect(returnedText).not.toContain('old-secret-test');
    expect(returnedText).toContain('new-public');
    expect(returnedText).not.toContain('old-private');
    expect(returnedText).not.toContain('failure');
    expect(
      checkRequests.map((request) => request.match(/\/commits\/([a-f0-9]{40})\//u)?.[1]),
    ).toEqual([HEAD_A, HEAD_A, HEAD_B, HEAD_B]);
  });

  it('marks a failed continuation unavailable on a stable head, not as absent tests', async () => {
    const { client, checkRequests } = setupTransport((_head, pageNumber) =>
      pageNumber === 1
        ? page(Array.from({ length: 100 }, (_, index) => checkRun(index + 1, HEAD_A, 'success')))
        : new Response('{}', { status: 503 }),
    );
    const result = await assembleCurrentTestpilotHeadEvidence(
      binding(HEAD_A),
      changes,
      {
        checks: (head) => client.listHeadCheckRuns!(head),
        coverage: async () => ({
          binding: {
            installationId: identity.installationId,
            repositoryId: identity.repositoryId,
            repository: `${identity.owner}/${identity.repo}`,
            head: HEAD_A,
          },
          reports: [],
        }),
      },
      async () => binding(HEAD_A),
    );

    expect(result.status).toBe('current');
    if (result.status !== 'current') throw new Error('expected stable-head evidence');
    expect(result.evidence.checks).toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    expect(result.evidence.coverage).toEqual({
      status: 'available',
      summary: { changedLines: 4, coveredLines: 0 },
      files: [
        {
          path: 'src/shared.ts',
          ranges: [{ start: 1, end: 4, kind: 'unknown', testIds: [] }],
        },
      ],
    });
    expect(
      checkRequests.map((request) => request.match(/\/commits\/([a-f0-9]{40})\//u)?.[1]),
    ).toEqual([HEAD_A, HEAD_A]);
  });
});
