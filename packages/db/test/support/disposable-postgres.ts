import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolConfig } from 'pg';

type Startup = { admin: PoolConfig; worker: PoolConfig; schema: string } | { error: string };

export interface DisposablePostgres {
  admin: Pool;
  worker: Pool;
  schema: string;
  close(): Promise<void>;
}

export async function startDisposablePostgres(): Promise<DisposablePostgres> {
  const script = fileURLToPath(new URL('./disposable-postgres-supervisor.mjs', import.meta.url));
  const child: ChildProcess = fork(script, [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let diagnostic = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    diagnostic = (diagnostic + chunk.toString()).slice(-1000);
  });
  const startup = await new Promise<Startup>((resolve, reject) => {
    child.once('message', (message: Startup) => resolve(message));
    child.once('error', reject);
    child.once('exit', (code) =>
      reject(new Error(`disposable PostgreSQL supervisor exited (${code})`)),
    );
  });
  if ('error' in startup) {
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    if (child.connected) child.disconnect();
    await exited;
    throw new Error(startup.error);
  }
  const admin = new Pool(startup.admin);
  const worker = new Pool(startup.worker);
  let closing = false;
  let connectionFailed = false;
  for (const pool of [admin, worker]) {
    pool.on('error', () => {
      if (!closing) connectionFailed = true;
    });
    pool.on('connect', (client) => {
      client.on('error', () => {
        if (!closing) connectionFailed = true;
      });
    });
  }
  return {
    admin,
    worker,
    schema: startup.schema,
    close: async () => {
      closing = true;
      const drained = Promise.allSettled([admin.end(), worker.end()]);
      if (child.exitCode !== null || child.signalCode !== null || !child.connected)
        throw new Error('disposable PostgreSQL supervisor exited early');
      const exited = new Promise<void>((resolve, reject) => {
        child.once('exit', (code) => {
          if (code === 0) resolve();
          else
            reject(new Error(`disposable PostgreSQL supervisor exited (${code}): ${diagnostic}`));
        });
      });
      child.disconnect();
      await exited;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const pools = await Promise.race([
        drained,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('fixture connections were not released')),
            1000,
          );
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
      const failedPool = pools.find((result) => result.status === 'rejected');
      if (failedPool?.status === 'rejected') throw failedPool.reason;
      if (connectionFailed) throw new Error('disposable PostgreSQL connection failed');
    },
  };
}
