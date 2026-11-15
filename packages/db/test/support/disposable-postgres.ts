import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { fixturePhases } from './fixture-phases.js';
import { supervisorMessage } from './disposable-postgres-diagnostics.mjs';

export interface DisposablePostgres {
  admin: Pool;
  worker: Pool;
  operations: Pool;
  schema: string;
  supervisorPid: number;
  watchdogPid: number;
  serverPid: number;
  supervisorExited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  cleanupPhases(): { phase: string; elapsedMs: number }[];
  close(): Promise<void>;
}

export async function startDisposablePostgres(): Promise<DisposablePostgres> {
  const script = fileURLToPath(new URL('./disposable-postgres-supervisor.mjs', import.meta.url));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  const child: ChildProcess = fork(script, [], {
    execArgv: [],
    env,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  const supervisorExited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => child.once('exit', (code, signal) => resolve({ code, signal })),
  );
  const phases = fixturePhases();
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    phases.add(text);
  });
  const startup = await new Promise<ReturnType<typeof supervisorMessage>>((resolve, reject) => {
    child.once('message', (message: unknown) => resolve(supervisorMessage(message)));
    child.once('error', reject);
    child.once('exit', (code) =>
      reject(
        new Error(
          `disposable PostgreSQL supervisor exited (${code}) [startup diagnostics: {"spawn":"unavailable","exit":"unavailable","reason":"unavailable"}]`,
        ),
      ),
    );
  });
  if (startup.kind !== 'startup') {
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    if (child.connected) child.disconnect();
    await exited;
    const error = startup.kind === 'error' ? startup.error : 'disposable PostgreSQL startup failed';
    const diagnostics = startup.kind === 'error' ? startup.diagnostics : {};
    throw new Error(`Error: ${error} [startup diagnostics: ${JSON.stringify(diagnostics)}]`);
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
    cleanupPhases: phases.snapshot,
    close: async () => {
      closing = true;
      const drained = Promise.allSettled([admin.end(), worker.end(), operations.end()]);
      if (child.exitCode !== null || child.signalCode !== null || !child.connected)
        throw new Error('disposable PostgreSQL supervisor exited early');
      const exited = new Promise<void>((resolve, reject) => {
        child.once('exit', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`disposable PostgreSQL supervisor exited (${code})`));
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
