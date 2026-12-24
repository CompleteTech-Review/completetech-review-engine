import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type * as Sqlite from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
interface ReviewDraft {
  id: string;
  summary: string;
}

export function registerSqliteDevelopment(app: FastifyInstance, databasePath: string): () => void {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof Sqlite;
  const database = new DatabaseSync(databasePath);
  let ready: ReturnType<Sqlite.DatabaseSync['prepare']>;
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS review_drafts (
        id TEXT PRIMARY KEY,
        summary TEXT NOT NULL
      ) STRICT
    `);
    ready = database.prepare('SELECT 1 FROM review_drafts LIMIT 1');
    const insert = database.prepare('INSERT INTO review_drafts (id, summary) VALUES (?, ?)');
    const select = database.prepare('SELECT id, summary FROM review_drafts WHERE id = ?');
    app.addHook('onClose', async () => database.close());

    // The unauthenticated development API is private to the printed origin.
    // A browser can otherwise reach a loopback listener through an unrelated hostname.
    app.addHook('onRequest', async (request, reply) => {
      const { localAddress, localPort } = request.raw.socket;
      // Fastify injection has no network listener and uses localhost:80.
      const injected = localPort === undefined && !app.server.listening;
      const authority = injected ? 'localhost:80' : `127.0.0.1:${localPort}`;
      const { host, origin } = request.headers;
      if (
        (!injected && localAddress !== '127.0.0.1') ||
        host !== authority ||
        (origin !== undefined && origin !== `http://${authority}`)
      ) {
        return reply.code(403).send({ message: 'Local development requests only' });
      }
    });

    app.post<{ Body: { summary: string } }>(
      '/dev/review-drafts',
      {
        schema: {
          body: {
            type: 'object',
            required: ['summary'],
            additionalProperties: false,
            properties: { summary: { type: 'string', minLength: 1, maxLength: 2000 } },
          },
        },
      },
      async (request, reply) => {
        const summary = request.body.summary.trim();
        if (!summary) return reply.code(400).send({ message: 'Summary must not be blank' });

        const draft: ReviewDraft = { id: randomUUID(), summary };
        insert.run(draft.id, draft.summary);
        return reply.code(201).header('location', `/dev/review-drafts/${draft.id}`).send(draft);
      },
    );

    app.get<{ Params: { id: string } }>('/dev/review-drafts/:id', async (request, reply) => {
      const draft = select.get(request.params.id);
      if (!draft) return reply.code(404).send({ message: 'Review draft not found' });

      return { id: draft.id, summary: draft.summary };
    });
  } catch (error) {
    database.close();
    throw error;
  }

  return () => {
    ready.get();
  };
}
