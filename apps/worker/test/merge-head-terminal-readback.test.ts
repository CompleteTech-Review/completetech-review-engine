import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  createMergeGroupCheckReporter,
} from '@ctr/review';
import { readBackMergeHeadTerminal } from '../src/merge-head-terminal-readback.js';

const prHead = 'a'.repeat(40);
const groupHead = 'b'.repeat(40);
const runId = 'reviewed-run-17';
const origin = 'https://app.example.test';
const detailsUrl = `${origin}/dashboard/runs/${runId}`;
const tokenUrl = 'https://api.github.com/app/installations/42/access_tokens';
const checksUrl = 'https://api.github.com/repos/owner/repo/check-runs';
const target = {
  checkRunId: 5001,
  groupHeadSha: groupHead,
  runId,
  dashboardOrigin: origin,
  expectedConclusion: 'failure' as const,
};

type Sent = { method: string; url: string; body: Record<string, unknown> | undefined };
let dir: string;
let sent: Sent[];
let record: Record<string, unknown> | undefined;
let failCompletionAfterApply: boolean;
let unavailableRead: boolean;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'merge-head-readback-'));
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
  unavailableRead = false;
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
      record = { id: 5001, conclusion: null, app: { id: 900 }, ...body };
      return Response.json(record, { status: 201 });
    }
    if (url === `${checksUrl}/5001` && method === 'GET') {
      if (unavailableRead) return Response.json({ message: 'unavailable' }, { status: 503 });
      return Response.json(record);
    }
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

function newClient() {
  return createCheckRunClient({
    app: 'review',
    appId: 900,
    installationId: 42,
    repositoryId: 123,
    owner: 'owner',
    repo: 'repo',
  });
}

const completedRecord = () => ({
  id: 5001,
  name: AGGREGATE_CHECK_NAME,
  head_sha: groupHead,
  external_id: `run:${runId}`,
  status: 'completed',
  conclusion: 'failure',
  details_url: detailsUrl,
  app: { id: 900 },
});

describe('merge-group terminal readback through the check-run client', () => {
  it('restores terminal state after accepted completion lost its response', async () => {
    const firstClient = newClient();
    const reporter = createMergeGroupCheckReporter(firstClient, origin);
    try {
      failCompletionAfterApply = true;
      await expect(
        reporter(
          { action: 'checks_requested', installationId: 42, repositoryId: 123, headSha: groupHead },
          {
            installationId: 42,
            repositoryId: 123,
            pullRequestNumber: 17,
            runId,
            prHeadSha: prHead,
            prTreeSha: 'c'.repeat(40),
            mergeGroupHeadSha: groupHead,
            mergeGroupTreeSha: 'c'.repeat(40),
            reviewedInputs: {
              baseSha: 'd'.repeat(40),
              effectivePolicyDigest: 'e'.repeat(64),
              reviewInputsDigest: 'f'.repeat(64),
            },
            mergeGroupInputs: {
              baseSha: 'd'.repeat(40),
              effectivePolicyDigest: 'e'.repeat(64),
              reviewInputsDigest: 'f'.repeat(64),
            },
            check: {
              name: AGGREGATE_CHECK_NAME,
              head_sha: prHead,
              status: 'completed',
              conclusion: 'failure',
              output: { title: 'Review', summary: 'Blocked', text: 'Finding details' },
            },
          },
        ),
      ).rejects.toThrow('publication outcome is uncertain');
    } finally {
      firstClient.close();
    }

    const replacement = newClient();
    try {
      const result = await readBackMergeHeadTerminal({ ...target, reader: replacement });
      expect(result).toEqual({ kind: 'resolved', existing: { id: 5001, status: 'completed' } });
      if (result.kind !== 'resolved') throw new Error('expected confirmed terminal readback');
      const lifecycle = createAggregateCheckLifecycle(replacement, {
        runId,
        headSha: groupHead,
        dashboardOrigin: origin,
        existing: result.existing,
      });
      const before = sent.filter(({ method }) => method === 'PATCH').length;
      await expect(
        lifecycle.complete({
          runId,
          check: {
            name: AGGREGATE_CHECK_NAME,
            head_sha: groupHead,
            status: 'completed',
            conclusion: 'failure',
            output: { title: 'Review', summary: 'Blocked', text: 'Finding details' },
          },
        }),
      ).rejects.toMatchObject({ reason: 'transition' });
      expect(sent.filter(({ method }) => method === 'PATCH')).toHaveLength(before);
      expect(
        sent.filter(({ method, url }) => method === 'PATCH' && url === `${checksUrl}/5001`),
      ).toHaveLength(2);
    } finally {
      replacement.close();
    }
  });

  it.each([
    ['different retained ID', { id: 5002 }],
    ['PR head', { head_sha: prHead }],
    ['different group', { head_sha: '9'.repeat(40) }],
    ['wrong run', { external_id: 'run:another-run' }],
    ['wrong dashboard URL', { details_url: `${origin}/dashboard/runs/another-run` }],
    ['stale state', { status: 'in_progress', conclusion: null }],
    ['changed conclusion', { conclusion: 'success' }],
    ['wrong aggregate name', { name: 'Other check' }],
  ])('returns unresolved for %s metadata', async (_label, patch) => {
    const client = newClient();
    try {
      record = { ...completedRecord(), ...patch };
      await expect(readBackMergeHeadTerminal({ ...target, reader: client })).resolves.toEqual({
        kind: 'unresolved',
      });
      expect(sent.filter(({ method }) => method === 'PATCH')).toEqual([]);
    } finally {
      client.close();
    }
  });

  it('returns unresolved when the repository-bound read is unavailable', async () => {
    const client = newClient();
    try {
      record = completedRecord();
      unavailableRead = true;
      await expect(readBackMergeHeadTerminal({ ...target, reader: client })).resolves.toEqual({
        kind: 'unresolved',
      });
    } finally {
      client.close();
    }
  });
});
