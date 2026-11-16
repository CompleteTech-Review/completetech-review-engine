import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Pool } from 'pg';
import { OwnedFixturePool } from './owned-fixture-pool.js';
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

// Observe each owned handle before startup can emit any lifecycle events.  An
// error is evidence of failure, never a substitute for a successful event.
export function observeSupervisorLifecycle(child: ChildProcess) {
  const errors: unknown[] = [];
  let finishIpc!: () => void;
  let finishStderr!: () => void;
  let finishSpawnFailure!: () => void;
  const ipcDisconnected = new Promise<void>((resolve) => {
    finishIpc = resolve;
    child.once('disconnect', resolve);
  });
  const stderrClosed = new Promise<void>((resolve) => {
    finishStderr = resolve;
    const stderr = child.stderr;
    if (!stderr) {
      errors.push(new Error('disposable PostgreSQL supervisor stderr unavailable'));
      resolve();
      return;
    }
    let ended = false;
    stderr.once('end', () => {
      ended = true;
    });
    stderr.once('close', () => {
      if (!ended)
        errors.push(new Error('disposable PostgreSQL supervisor stderr closed before end'));
      resolve();
    });
    stderr.on('error', (error) => {
      errors.push(error);
      resolve();
    });
  });
  const supervisorExited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      finishSpawnFailure = () => resolve({ code: null, signal: null });
      child.once('exit', (code, signal) => resolve({ code, signal }));
    },
  );
  child.on('error', (error) => {
    errors.push(error);
    // Spawn failure has no exit or IPC disconnect event. Other child errors
    // can be IPC failures, but still require the actual process exit.
    if (child.pid === undefined) {
      finishSpawnFailure();
      finishStderr();
    }
    finishIpc();
  });
  return { supervisorExited, ipcDisconnected, stderrClosed, errors, ipcFailed: finishIpc };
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
  const lifecycle = observeSupervisorLifecycle(child);
  const { supervisorExited } = lifecycle;
  // Preserve only a bounded overlap for phase markers split across chunks.
  let telemetryTail = '';
  const markers = [
    'CTR_FIXTURE_PHASE watchdog server-exit',
    'CTR_FIXTURE_PHASE watchdog remove-end',
    'CTR_FIXTURE_PHASE supervisor watchdog-exit',
  ];
  const observedMarkers = new Set<string>();
  const phases = fixturePhases();
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString();
    const window = telemetryTail + text;
    for (const marker of markers) if (window.includes(marker)) observedMarkers.add(marker);
    telemetryTail = window.slice(-Math.max(...markers.map((marker) => marker.length - 1)));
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
  const admin = new OwnedFixturePool({ ...startup.admin, connectionTimeoutMillis: 1000 });
  const worker = new OwnedFixturePool(startup.worker);
  const operations = new OwnedFixturePool(startup.worker);
  const pools = [admin, worker, operations];
  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closePromise) return closePromise;
    // Assign the promise before invoking any caller callbacks during cancellation.
    let resolveClose!: () => void;
    let rejectClose!: (error: unknown) => void;
    closePromise = new Promise<void>((resolve, reject) => {
      resolveClose = resolve;
      rejectClose = reject;
    });
    for (const pool of pools) pool.seal();
    const run = async () => {
      const failures: unknown[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('fixture connections were not released')), 1000);
      });
      try {
        for (const pool of pools) pool.cancelPending();
        await Promise.race([Promise.all(pools.map((pool) => pool.drained())), deadline]);
        const outcomes = await Promise.race([
          Promise.allSettled(pools.map((pool) => Promise.resolve().then(() => pool.end()))),
          deadline,
        ]);
        for (const outcome of outcomes)
          if (outcome.status === 'rejected') failures.push(outcome.reason);
        await Promise.race([Promise.all(pools.map((pool) => pool.clientsEnded())), deadline]);
      } catch (error) {
        failures.push(error);
      } finally {
        if (timer) clearTimeout(timer);
      }

      if (child.exitCode !== null || child.signalCode !== null || !child.connected) {
        failures.push(new Error('disposable PostgreSQL supervisor exited early'));
      } else {
        try {
          child.disconnect();
        } catch (error) {
          failures.push(error);
          lifecycle.ipcFailed();
        }
      }
      const exit = await supervisorExited;
      if (
        exit.code !== 0 &&
        !failures.some(
          (error) => error instanceof Error && error.message.includes('supervisor exited early'),
        )
      ) {
        failures.push(new Error(`disposable PostgreSQL supervisor exited (${exit.code})`));
      }
      await Promise.all([lifecycle.stderrClosed, lifecycle.ipcDisconnected]);
      if (existsSync(dirname(String(startup.worker.host))))
        failures.push(new Error('disposable PostgreSQL root cleanup incomplete'));
      if (observedMarkers.size !== markers.length) {
        failures.push(new Error('disposable PostgreSQL shutdown evidence incomplete'));
      }
      failures.push(...lifecycle.errors, ...pools.flatMap((pool) => pool.failures));
      const unique = [...new Set(failures)];
      if (unique.length === 1) throw unique[0];
      if (unique.length) throw new AggregateError(unique, String(unique[0]));
    };
    void run().then(resolveClose, rejectClose);
    return closePromise;
  };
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
    close,
  };
}
