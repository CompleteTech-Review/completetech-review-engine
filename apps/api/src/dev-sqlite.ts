import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import Fastify, { type FastifyInstance } from 'fastify';

interface ReviewDraft {
  id: string;
  summary: string;
}

export function buildSqliteDevelopmentApp(
  databasePath: string,
  environment = process.env.NODE_ENV,
): FastifyInstance {
  if (environment !== 'development') {
    throw new Error('SQLite API mode requires NODE_ENV=development');
  }

  const app = Fastify({ bodyLimit: 16 * 1024 });
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS review_drafts (
        id TEXT PRIMARY KEY,
        summary TEXT NOT NULL
      ) STRICT
    `);
    const ready = database.prepare('SELECT 1 FROM review_drafts LIMIT 1');
    const insert = database.prepare('INSERT INTO review_drafts (id, summary) VALUES (?, ?)');
    const select = database.prepare('SELECT id, summary FROM review_drafts WHERE id = ?');
    app.addHook('onClose', async () => database.close());

    app.get('/readyz', async () => {
      ready.get();
      return { status: 'ready', checks: { database: 'sqlite' } };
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

  return app;
}
