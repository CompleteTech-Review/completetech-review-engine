import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolConfig } from 'pg';

type Startup =
  | {
      admin: PoolConfig;
      worker: PoolConfig;
      schema: string;
      supervisorPid: number;
      watchdogPid: number;
      serverPid: number;
    }
  | { error: string };

export interface DisposablePostgres {
  admin: Pool;
  worker: Pool;
  operations: Pool;
  schema: string;
  supervisorPid: number;
  watchdogPid: number;
  serverPid: number;
  supervisorExited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  close(): Promise<void>;
}

export async function startDisposablePostgres(
  options: {
    temporaryDirectory?: string;
    signal?: AbortSignal;
  } = {},
): Promise<DisposablePostgres> {
  if (options.signal?.aborted) throw new Error('disposable PostgreSQL startup cancelled');
  const script = fileURLToPath(new URL('./disposable-postgres-supervisor.mjs', import.meta.url));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  if (options.temporaryDirectory !== undefined) env['TMPDIR'] = options.temporaryDirectory;
  const child: ChildProcess = fork(script, [], {
    execArgv: [],
    // Verification phases own a process group. Let the existing IPC owner survive
    // group escalation so it can dispose nested clusters after controller loss.
    detached: process.env['CTR_DB_VERIFICATION_PHASE'] === '1',
    env,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const supervisorExited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', () => {
        if (child.pid === undefined) resolve({ code: null, signal: null });
      });
    },
  );
  let diagnostic = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    diagnostic = (diagnostic + chunk.toString()).slice(-1000);
  });
  let onAbort: (() => void) | undefined;
  let startup: Startup;
  try {
    startup = await new Promise<Startup>((resolve, reject) => {
      onAbort = () => {
        if (child.connected) child.disconnect();
        reject(new Error('disposable PostgreSQL startup cancelled'));
      };
      child.once('message', (message: Startup) => resolve(message));
      child.once('error', reject);
      child.once('exit', (code) =>
        reject(new Error(`disposable PostgreSQL supervisor exited (${code})`)),
      );
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
    });
  } catch (error) {
    if (child.connected) child.disconnect();
    // The existing initialization deadline remains intact. IPC loss prevents
    // publishing a ready cluster and lets its independent owners dispose it.
    await supervisorExited;
    throw error;
  } finally {
    if (onAbort) options.signal?.removeEventListener('abort', onAbort);
  }
  if ('error' in startup) {
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    if (child.connected) child.disconnect();
    await exited;
    throw new Error(startup.error);
  }
  const admin = new Pool({ ...startup.admin, connectionTimeoutMillis: 1000 });
  const worker = new Pool(startup.worker);
  const operations = new Pool(startup.worker);
  let closing = false;
  let connectionFailed = false;
  for (const pool of [admin, worker, operations]) {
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
    operations,
    schema: startup.schema,
    supervisorPid: startup.supervisorPid,
    watchdogPid: startup.watchdogPid,
    serverPid: startup.serverPid,
    supervisorExited,
    close: async () => {
      closing = true;
      const drained = Promise.allSettled([admin.end(), worker.end(), operations.end()]);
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
