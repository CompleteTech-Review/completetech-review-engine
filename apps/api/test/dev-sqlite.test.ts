import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSqliteDevelopmentApp } from '../src/dev-sqlite.js';

describe('SQLite development API', () => {
  it('reports readiness and reads a synthetic draft after reopening the database', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ctr-api-sqlite-test-'));
    const path = join(directory, 'development.sqlite');
    let app: ReturnType<typeof buildSqliteDevelopmentApp> | undefined;
    try {
      app = buildSqliteDevelopmentApp(path, 'development');
      const readiness = await app.inject({ method: 'GET', url: '/readyz' });
      expect(readiness.statusCode).toBe(200);
      expect(readiness.json()).toEqual({ status: 'ready', checks: { database: 'sqlite' } });

      const summary = "Synthetic review's first draft";
      const created = await app.inject({
        method: 'POST',
        url: '/dev/review-drafts',
        payload: { summary },
      });
      expect(created.statusCode).toBe(201);
      const draft = created.json<{ id: string; summary: string }>();
      const url = `/dev/review-drafts/${draft.id}`;
      expect(created.headers.location).toBe(url);

      await app.close();
      app = buildSqliteDevelopmentApp(path, 'development');
      const read = await app.inject({ method: 'GET', url });
      expect(read.statusCode).toBe(200);
      expect(read.json()).toEqual({ id: draft.id, summary });

      const missing = await app.inject({ method: 'GET', url: '/dev/review-drafts/missing' });
      expect(missing.statusCode).toBe(404);
    } finally {
      try {
        await app?.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

  it('keeps multiple drafts separately addressable in one session', async () => {
    const app = buildSqliteDevelopmentApp(':memory:', 'development');
    try {
      const summaries = ['Synthetic review A', 'Synthetic review B'];
      const drafts = [];
      for (const summary of summaries) {
        const created = await app.inject({
          method: 'POST',
          url: '/dev/review-drafts',
          payload: { summary },
        });
        expect(created.statusCode).toBe(201);
        const { id } = created.json<{ id: string }>();
        const url = `/dev/review-drafts/${id}`;
        expect(created.headers.location).toBe(url);
        drafts.push({ id, summary, url });
      }

      expect(new Set(drafts.map(({ id }) => id)).size).toBe(summaries.length);
      for (const { id, summary, url } of drafts) {
        const response = await app.inject({ method: 'GET', url });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ id, summary });
      }
    } finally {
      await app.close();
    }
  });

  it('rejects blank and missing summaries', async () => {
    const app = buildSqliteDevelopmentApp(':memory:', 'development');
    try {
      for (const payload of [{ summary: '   ' }, {}]) {
        const response = await app.inject({ method: 'POST', url: '/dev/review-drafts', payload });
        expect(response.statusCode).toBe(400);
      }
    } finally {
      await app.close();
    }
  });

  it('requires explicit development mode', () => {
    expect(() => buildSqliteDevelopmentApp(':memory:', 'production')).toThrow(
      'SQLite API mode requires NODE_ENV=development',
    );
  });
});
