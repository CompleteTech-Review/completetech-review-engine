import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createCheckRunClient } from '@ctr/github-app';
import { AGGREGATE_CHECK_NAME, createAggregateCheckLifecycle } from '@ctr/review';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('bounds composed Unicode output through the client into an in-memory transport', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'check-output-fixture-'));
  try {
    const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    });
    const keyPath = join(dir, 'fixture.pem');
    await writeFile(keyPath, key);
    vi.stubEnv('CTR_REVIEW_APP_CLIENT_ID', 'synthetic');
    vi.stubEnv('CTR_REVIEW_APP_PRIVATE_KEY_PATH', keyPath);
    const head = 'a'.repeat(40);
    const details = 'https://example.test/dashboard/runs/run-1';
    let sent: Record<string, unknown> | undefined;
    const record = {
      id: 5001,
      name: AGGREGATE_CHECK_NAME,
      head_sha: head,
      external_id: 'run:run-1',
      status: 'in_progress',
      conclusion: null,
      details_url: details,
      app: { id: 900 },
      html_url: 'https://github.com/x',
    };
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method;
      if (
        url === 'https://api.github.com/app/installations/42/access_tokens' &&
        method === 'POST'
      ) {
        return Response.json(
          {
            token: 'synthetic-token',
            expires_at: new Date(Date.now() + 3600000).toISOString(),
            permissions: { checks: 'write', metadata: 'read' },
            repositories: [{ id: 123 }],
          },
          { status: 201 },
        );
      }
      if (url === 'https://api.github.com/repos/owner/repo/check-runs/5001' && method === 'GET')
        return Response.json(record);
      if (url === 'https://api.github.com/repos/owner/repo/check-runs/5001' && method === 'PATCH') {
        sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return Response.json({ ...record, ...sent });
      }
      throw new Error(`Unexpected fixture request: ${method} ${url}`);
    });
    const client = createCheckRunClient({
      app: 'review',
      appId: 900,
      installationId: 42,
      repositoryId: 123,
      owner: 'owner',
      repo: 'repo',
    });
    try {
      const lifecycle = createAggregateCheckLifecycle(client, {
        runId: 'run-1',
        headSha: head,
        dashboardOrigin: 'https://example.test',
        existing: { id: 5001, status: 'in_progress' },
      });
      await lifecycle.complete({
        runId: 'run-1',
        check: {
          name: AGGREGATE_CHECK_NAME,
          head_sha: head,
          status: 'completed',
          conclusion: 'neutral',
          output: { title: 'Review', summary: '🌱'.repeat(65_536), text: '🌼'.repeat(65_536) },
        },
      });
      const output = sent?.output as { title: string; summary: string; text: string };
      expect(output).toEqual({
        title: 'Review',
        summary: '🌱'.repeat(65_521) + '\n… [truncated]',
        text: '🌼'.repeat(65_521) + '\n… [truncated]',
      });
      expect(Array.from(output.summary)).toHaveLength(65_535);
      expect(Array.from(output.text)).toHaveLength(65_535);
    } finally {
      client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
