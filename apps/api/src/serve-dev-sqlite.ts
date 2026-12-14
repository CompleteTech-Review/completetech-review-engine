import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSqliteDevelopmentApp } from './dev-sqlite.js';

async function serve(): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-api-sqlite-'));
  let app: ReturnType<typeof buildSqliteDevelopmentApp> | undefined;
  let stopping: Promise<void> | undefined;

  function stop(): Promise<void> {
    stopping ??= (async () => {
      try {
        await app?.close();
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    })();
    return stopping;
  }

  function onSignal(): void {
    void stop().catch(() => {
      process.stderr.write('SQLite development API shutdown failed\n');
      process.exitCode = 1;
    });
  }

  try {
    app = buildSqliteDevelopmentApp(join(directory, 'development.sqlite'));
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    process.stdout.write(`SQLite development API listening at ${address}\n`);
  } catch (error) {
    await stop();
    throw error;
  }
}

try {
  await serve();
} catch {
  process.stderr.write('SQLite development API startup failed (requires NODE_ENV=development)\n');
  process.exitCode = 1;
}
