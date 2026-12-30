import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createMergeGroupCheckReporter } from '@ctr/review';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const tree = 'c'.repeat(40);
const runId = 'reviewed-run-17';
const origin = 'https://app.example.test';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const tokenUrl = 'https://api.github.com/app/installations/42/access_tokens';
const checksUrl = 'https://api.github.com/repos/owner/repo/check-runs';
const delivery = {
  action: 'checks_requested',
  installationId: 42,
  repositoryId: 123,
  headSha: groupHead,
} as const;
const inputs = {
  baseSha: 'd'.repeat(40),
  effectivePolicyDigest: 'e'.repeat(64),
  reviewInputsDigest: 'f'.repeat(64),
};
const source = {
  installationId: 42,
  repositoryId: 123,
  pullRequestNumber: 17,
  runId,
  prHeadSha: prHead,
  prTreeSha: tree,
  mergeGroupHeadSha: groupHead,
  mergeGroupTreeSha: tree,
  reviewedInputs: inputs,
  mergeGroupInputs: inputs,
  check: {
    name: AGGREGATE_CHECK_NAME,
    head_sha: prHead,
    status: 'completed' as const,
    conclusion: 'failure' as const,
    output: { title: 'Review', summary: 'Blocking finding', text: 'Details from PR review' },
  },
};

type Sent = { method: string; url: string; body: Record<string, unknown> | undefined };
let dir: string;
let sent: Sent[];
let record: Record<string, unknown> | undefined;
let failCompletionAfterApply: boolean;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'merge-head-check-fixture-'));
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  });
  await writeFile(join(dir, 'fixture.pem'), key);
  vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic');
  vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', join(dir, 'fixture.pem'));
  sent = [];
  record = undefined;
  failCompletionAfterApply = false;
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body
      ? (JSON.parse(String(init.body)) as Record<string, unknown>)
      : undefined;
    sent.push({ method, url, body });
    if (url === tokenUrl && method === 'POST') {
      return Response.json(
        {
          token: 'synthetic-token',
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          permissions: { checks: 'write', metadata: 'read' },
          repositories: [{ id: 123 }],
        },
        { status: 201 },
      );
    }
    if (url === checksUrl && method === 'POST') {
      record = {
        id: 5001,
        name: body?.name,
        head_sha: body?.head_sha,
        external_id: body?.external_id,
        status: 'queued',
        conclusion: null,
        details_url: body?.details_url,
        app: { id: 900 },
        ...body,
      };
      return Response.json(record, { status: 201 });
    }
    if (url === `${checksUrl}/5001` && method === 'GET') return Response.json(record);
    if (url === `${checksUrl}/5001` && method === 'PATCH') {
      record = { ...record, ...body };
      if (failCompletionAfterApply && body?.status === 'completed') {
        failCompletionAfterApply = false;
        throw new Error('response lost after remote apply');
      }
      return Response.json(record);
    }
    throw new Error(`Unexpected fixture request: ${method} ${url}`);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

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

describe('merge group reporter through the real check client', () => {
  it('publishes the PR result on the distinct group head and returns check metadata', async () => {
    const { client, report } = newReporter();
    try {
      const completed = await report(delivery, source);
      expect(completed).toMatchObject({
        id: 5001,
        name: AGGREGATE_CHECK_NAME,
        headSha: groupHead,
        externalId: `run:${runId}`,
        status: 'completed',
        conclusion: 'failure',
        detailsUrl,
      });
      const checkRequests = sent.filter((request) => request.url.startsWith(checksUrl));
      expect(checkRequests.map(({ method, url }) => `${method} ${url}`)).toEqual([
        `POST ${checksUrl}`,
        `GET ${checksUrl}/5001`,
        `PATCH ${checksUrl}/5001`,
        `GET ${checksUrl}/5001`,
        `PATCH ${checksUrl}/5001`,
      ]);
      const writes = checkRequests.filter(({ method }) => method !== 'GET');
      expect(writes.map(({ body }) => body?.status)).toEqual([
        'queued',
        'in_progress',
        'completed',
      ]);
      expect(writes.map(({ body }) => body?.head_sha ?? body?.details_url)).toEqual([
        groupHead,
        detailsUrl,
        detailsUrl,
      ]);
      expect(writes[0]?.body).toMatchObject({
        name: AGGREGATE_CHECK_NAME,
        head_sha: groupHead,
        external_id: `run:${runId}`,
        details_url: detailsUrl,
      });
      expect(writes[2]?.body).toMatchObject({
        conclusion: 'failure',
        details_url: detailsUrl,
        output: source.check.output,
      });
      expect(writes.every(({ body }) => body?.head_sha !== prHead)).toBe(true);
    } finally {
      client.close();
    }
  });

  it('rejects mismatched review input digests before any transport request', async () => {
    const { client, report } = newReporter();
    try {
      await expect(
        report(delivery, {
          ...source,
          mergeGroupInputs: { ...inputs, reviewInputsDigest: '9'.repeat(64) },
        }),
      ).rejects.toThrow();
      expect(sent).toEqual([]);
    } finally {
      client.close();
    }
  });

  it('does not replay a completion update with an ambiguous outcome', async () => {
    const { client, report } = newReporter();
    try {
      failCompletionAfterApply = true;
      await expect(report(delivery, source)).rejects.toThrow('publication outcome is uncertain');
      const before = sent.length;
      await expect(report(delivery, source)).rejects.toThrow('already attempted');
      expect(sent).toHaveLength(before);
      expect(
        sent.filter(({ method, url }) => method === 'PATCH' && url === `${checksUrl}/5001`),
      ).toHaveLength(2);
      expect(record).toMatchObject({ status: 'completed', conclusion: 'failure' });
    } finally {
      client.close();
    }
  });
});
