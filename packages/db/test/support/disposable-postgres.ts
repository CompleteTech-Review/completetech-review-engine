import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolConfig } from 'pg';
import { drainFixturePools, PoolDrain } from './pool-drain.js';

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
  registerPool(pool: Pool): void;
  close(): Promise<void>;
}

export function throwCleanupFailures(
  failures: unknown[],
  state: { drainFailed?: boolean; supervisorExitedEarly?: boolean } = {},
): void {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(
      failures,
      [
        'disposable PostgreSQL cleanup failed',
        ...(state.drainFailed ? ['pool drain failed'] : []),
        ...(state.supervisorExitedEarly ? ['supervisor exited early'] : []),
      ].join(': '),
    );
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
  const admin = new Pool({ ...startup.admin, connectionTimeoutMillis: 1000 });
  const worker = new Pool(startup.worker);
  const operations = new Pool(startup.worker);
  const drain = new PoolDrain();
  const pools = [worker, operations];
  for (const pool of [admin, ...pools]) drain.track(pool);
  return {
    admin,
    worker,
    operations,
    schema: startup.schema,
    supervisorPid: startup.supervisorPid,
    watchdogPid: startup.watchdogPid,
    serverPid: startup.serverPid,
    supervisorExited,
    registerPool: (pool) => {
      pools.push(pool);
      drain.track(pool);
    },
    close: async () => {
      const failures: unknown[] = [];
      let drainFailed = false;
      let supervisorExitedEarly = false;
      try {
        await drainFixturePools(drain, pools, admin);
      } catch (error) {
        failures.push(error);
        drainFailed = true;
      }
      try {
        drain.assertHealthy();
      } catch (error) {
        failures.push(error);
      }
      if (child.exitCode !== null || child.signalCode !== null || !child.connected) {
        supervisorExitedEarly = true;
        failures.push(new Error('disposable PostgreSQL supervisor exited early'));
      } else {
        const exited = new Promise<void>((resolve, reject) => {
          child.once('exit', (code) => {
            if (code === 0) resolve();
            else
              reject(new Error(`disposable PostgreSQL supervisor exited (${code}): ${diagnostic}`));
          });
        });
        child.disconnect();
        try {
          await exited;
        } catch (error) {
          failures.push(error);
        }
      }
      throwCleanupFailures(failures, { drainFailed, supervisorExitedEarly });
    },
  };
}
