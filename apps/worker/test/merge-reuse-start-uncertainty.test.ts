import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createMergeGroupCheckReporter } from '@ctr/review';

const prHead = 'a'.repeat(40);
const tree = 'c'.repeat(40);
const origin = 'https://app.example.test';
const tokenUrl = 'https://api.github.com/app/installations/42/access_tokens';
const checksUrl = 'https://api.github.com/repos/owner/repo/check-runs';
const inputs = {
  baseSha: 'd'.repeat(40),
  effectivePolicyDigest: 'e'.repeat(64),
  reviewInputsDigest: 'f'.repeat(64),
};

type Sent = { method: string; url: string; body: Record<string, unknown> | undefined };
type RemoteCheck = Record<string, unknown> & {
  id: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
};

let dir: string;
let sent: Sent[];
let checks: Map<number, RemoteCheck>;
let failCreateAfterApply: boolean;
let failStartAfterApply: boolean;
let returnWrongHeadOnce: boolean;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'merge-reuse-start-fixture-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'fixture.pem'), key);
  sent = [];
  checks = new Map();
  failCreateAfterApply = false;
  failStartAfterApply = false;
  returnWrongHeadOnce = false;
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', join(dir, 'fixture.pem'));
  vi.stubGlobal('fetch', transport);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function transport(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const method = init?.method ?? 'GET';
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
  sent.push({ method, url, body });

  if (url === tokenUrl && method === 'POST') {
    return Promise.resolve(
      Response.json(
        {
          token: 'synthetic-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
        },
        { status: 201 },
      ),
    );
  }
  if (url === checksUrl && method === 'POST') {
    const id = 5000 + checks.size + 1;
    const check: RemoteCheck = {
      id,
      name: body?.name as string,
      head_sha: body?.head_sha as string,
      external_id: body?.external_id as string,
      status: 'queued',
      conclusion: null,
      details_url: body?.details_url as string,
      app: { id: 900 },
    };
    checks.set(id, check);
    if (failCreateAfterApply) {
      failCreateAfterApply = false;
      return Promise.reject(new Error('create response lost after remote apply'));
    }
    return Promise.resolve(Response.json(check, { status: 201 }));
  }

  const match = url.match(/^https:\/\/api\.github\.com\/repos\/owner\/repo\/check-runs\/(\d+)$/);
  if (match) {
    const id = Number(match[1]);
    const check = checks.get(id);
    if (!check) return Promise.resolve(Response.json({ message: 'missing' }, { status: 404 }));
    if (method === 'GET') {
      if (returnWrongHeadOnce) {
        returnWrongHeadOnce = false;
        return Promise.resolve(Response.json({ ...check, head_sha: '9'.repeat(40) }));
      }
      return Promise.resolve(Response.json(check));
    }
    if (method === 'PATCH') {
      Object.assign(check, body);
      if (failStartAfterApply && body?.status === 'in_progress') {
        failStartAfterApply = false;
        return Promise.reject(new Error('start response lost after remote apply'));
      }
      return Promise.resolve(Response.json(check));
    }
  }
  return Promise.reject(new Error(`Unexpected fixture request: ${method} ${url}`));
}

function newReporter() {
  const client = createCheckRunClient({
    app: 'review',
    appId: 900,
    installationId: 42,
    repositoryId: 123,
    owner: 'owner',
    repo: 'repo',
  });
  return { client, report: createMergeGroupCheckReporter(client, origin) };
}

function requestFor(headSha: string, runId: string) {
  return {
    delivery: { action: 'checks_requested', installationId: 42, repositoryId: 123, headSha },
    source: {
      installationId: 42,
      repositoryId: 123,
      pullRequestNumber: 17,
      runId,
      prHeadSha: prHead,
      prTreeSha: tree,
      mergeGroupHeadSha: headSha,
      mergeGroupTreeSha: tree,
      reviewedInputs: inputs,
      mergeGroupInputs: inputs,
      check: {
        name: AGGREGATE_CHECK_NAME,
        head_sha: prHead,
        status: 'completed' as const,
        conclusion: 'success' as const,
        output: { title: 'Review', summary: 'No blocking findings', text: '' },
      },
    },
  };
}

function expectSuccessfulWritesToMatchRun(runId: string, headSha: string, from: number) {
  const expectedUrl = `${origin}/dashboard/runs/${runId}`;
  const writes = sent
    .slice(from)
    .filter(({ url, method }) => url.startsWith(checksUrl) && method !== 'GET');
  expect(writes.map(({ method, body }) => [method, body?.status])).toEqual([
    ['POST', 'queued'],
    ['PATCH', 'in_progress'],
    ['PATCH', 'completed'],
  ]);
  expect(writes[0]?.body).toMatchObject({
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    external_id: `run:${runId}`,
    details_url: expectedUrl,
  });
  for (const { body } of writes.slice(1)) expect(body?.details_url).toBe(expectedUrl);
  const check = [...checks.values()].find((value) => value.head_sha === headSha);
  expect(check).toMatchObject({
    head_sha: headSha,
    external_id: `run:${runId}`,
    details_url: expectedUrl,
  });
}

describe('merge group reporter uncertain reuse starts through injected client transport', () => {
  it('stops after an accepted queued create loses its response and allows a distinct head', async () => {
    const { client, report } = newReporter();
    const first = requestFor('b'.repeat(40), 'run-create-uncertain');
    const other = requestFor('8'.repeat(40), 'run-distinct-create');
    try {
      failCreateAfterApply = true;
      await expect(report(first.delivery, first.source)).rejects.toThrow(
        'publication outcome is uncertain',
      );
      expect([...checks.values()][0]).toMatchObject({ status: 'queued', head_sha: 'b'.repeat(40) });
      const beforeRepeat = sent.length;
      await expect(report(first.delivery, first.source)).rejects.toThrow('already attempted');
      expect(sent).toHaveLength(beforeRepeat);
      expect(
        sent.filter(({ url, method }) => url.startsWith(checksUrl) && method === 'PATCH'),
      ).toHaveLength(0);

      const otherAttempt = sent.length;
      await expect(report(other.delivery, other.source)).resolves.toMatchObject({
        headSha: '8'.repeat(40),
        externalId: 'run:run-distinct-create',
        status: 'completed',
      });
      expectSuccessfulWritesToMatchRun('run-distinct-create', '8'.repeat(40), otherAttempt);
    } finally {
      client.close();
    }
  }, 30_000);

  it('stops after accepted in-progress transition loses its response and allows a distinct head', async () => {
    const { client, report } = newReporter();
    const first = requestFor('b'.repeat(40), 'run-start-uncertain');
    const other = requestFor('8'.repeat(40), 'run-distinct-start');
    try {
      failStartAfterApply = true;
      await expect(report(first.delivery, first.source)).rejects.toThrow(
        'publication outcome is uncertain',
      );
      expect([...checks.values()][0]).toMatchObject({
        status: 'in_progress',
        head_sha: 'b'.repeat(40),
      });
      const beforeRepeat = sent.length;
      await expect(report(first.delivery, first.source)).rejects.toThrow('already attempted');
      expect(sent).toHaveLength(beforeRepeat);
      expect(
        sent.filter(({ url, method }) => url.startsWith(checksUrl) && method === 'PATCH'),
      ).toHaveLength(1);

      const otherAttempt = sent.length;
      await expect(report(other.delivery, other.source)).resolves.toMatchObject({
        headSha: '8'.repeat(40),
        externalId: 'run:run-distinct-start',
        status: 'completed',
      });
      expectSuccessfulWritesToMatchRun('run-distinct-start', '8'.repeat(40), otherAttempt);
    } finally {
      client.close();
    }
  }, 30_000);

  it('stops on a readback for another head without transitioning and allows a distinct head', async () => {
    const { client, report } = newReporter();
    const first = requestFor('b'.repeat(40), 'run-readback-mismatch');
    const other = requestFor('8'.repeat(40), 'run-distinct-readback');
    try {
      returnWrongHeadOnce = true;
      await expect(report(first.delivery, first.source)).rejects.toThrow(
        'publication outcome is uncertain',
      );
      expect([...checks.values()][0]).toMatchObject({ status: 'queued', head_sha: 'b'.repeat(40) });
      const beforeRepeat = sent.length;
      await expect(report(first.delivery, first.source)).rejects.toThrow('already attempted');
      expect(sent).toHaveLength(beforeRepeat);
      expect(
        sent
          .slice(0, beforeRepeat)
          .filter(({ url, method }) => url.startsWith(checksUrl) && method === 'PATCH'),
      ).toHaveLength(0);

      const otherAttempt = sent.length;
      await expect(report(other.delivery, other.source)).resolves.toMatchObject({
        headSha: '8'.repeat(40),
        externalId: 'run:run-distinct-readback',
        status: 'completed',
      });
      expectSuccessfulWritesToMatchRun('run-distinct-readback', '8'.repeat(40), otherAttempt);
    } finally {
      client.close();
    }
  }, 30_000);
});
