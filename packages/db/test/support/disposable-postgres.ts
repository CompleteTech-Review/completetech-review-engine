import { fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, lstatSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Pool } from 'pg';
import { OwnedFixturePool } from './owned-fixture-pool.js';
import { fixturePhases } from './fixture-phases.js';
import { supervisorMessage } from './disposable-postgres-diagnostics.mjs';
import { CONTROLLER_SHUTDOWN_MS, SHUTDOWN_BUDGETS } from './fixture-shutdown-protocol.mjs';

export interface DisposablePostgres {
  admin: Pool;
  worker: Pool;
  operations: Pool;
  schema: string;
  supervisorPid: number;
  watchdogPid: number;
  serverPid: number;
  supervisorExited: Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>;
  cleanupPhases(): { phase: string; elapsedMs: number }[];
  cleanupOutcome: FixtureCleanupOutcome;
  close(): Promise<void>;
}

export interface FixtureCleanupSnapshot {
  closeSettled: boolean;
  finalizations: ('not-started' | 'pending' | 'fulfilled' | 'rejected')[];
  pools: ReturnType<OwnedFixturePool['cleanupStatus']>[];
  failures: unknown[];
  process: ProcessEvidenceSnapshot;
  complete: boolean;
}

export interface ProcessEvidenceSnapshot {
  exit: boolean;
  stderrEnd: boolean;
  stderrClose: boolean;
  ipc: boolean;
  serverExit: boolean;
  removeEnd: boolean;
  watchdogExit: boolean;
  rootAbsent: boolean;
}

/** Persistent actual evidence, separate from the bounded shutdown waits. */
export class ProcessEvidence {
  readonly observed: ProcessEvidenceSnapshot = {
    exit: false,
    stderrEnd: false,
    stderrClose: false,
    ipc: false,
    serverExit: false,
    removeEnd: false,
    watchdogExit: false,
    rootAbsent: false,
  };
  private resolve!: () => void;
  readonly settled = new Promise<void>((resolve) => {
    this.resolve = resolve;
  });
  private timer: ReturnType<typeof setTimeout> | undefined;
  private root: string | undefined;
  private tail = '';
  private done = false;
  constructor(private readonly errors: unknown[]) {}
  event(key: keyof ProcessEvidenceSnapshot): void {
    this.observed[key] = true;
    if (key === 'removeEnd' && this.root) this.pollRoot();
    this.check();
  }
  data(text: string): void {
    const markers = {
      serverExit: 'CTR_FIXTURE_PHASE watchdog server-exit',
      removeEnd: 'CTR_FIXTURE_PHASE watchdog remove-end',
      watchdogExit: 'CTR_FIXTURE_PHASE supervisor watchdog-exit',
    } as const;
    const window = this.tail + text;
    for (const [key, marker] of Object.entries(markers))
      if (window.includes(marker)) this.event(key as keyof typeof markers);
    this.tail = window.slice(
      -Math.max(...Object.values(markers).map((marker) => marker.length - 1)),
    );
  }
  watchRoot(root: string): void {
    this.root = root;
    this.pollRoot();
  }
  private pollRoot(): void {
    if (
      !this.root ||
      !this.observed.removeEnd ||
      this.done ||
      this.observed.rootAbsent ||
      this.timer
    )
      return;
    try {
      lstatSync(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.event('rootAbsent');
        return;
      }
      this.errors.push(error);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pollRoot();
    }, 100);
    this.timer.unref();
  }
  private check(): void {
    if (!this.done && Object.values(this.observed).every(Boolean)) {
      this.done = true;
      if (this.timer) clearTimeout(this.timer);
      this.resolve();
    }
  }
}

/** A live owner, independent of the bounded close promise. whenSettled never rejects;
 * a permanently stranded delegate, lease, or client leaves it pending. */
export class FixtureCleanupOutcome {
  private closeSettled = false;
  private readonly finalizations: FixtureCleanupSnapshot['finalizations'];
  private readonly failures: unknown[] = [];
  private resolveSettled!: () => void;
  private readonly settled = new Promise<void>((resolve) => {
    this.resolveSettled = resolve;
  });
  constructor(
    private readonly pools: OwnedFixturePool[],
    private readonly lifecycleErrors: unknown[],
    private readonly processEvidence: ProcessEvidence,
  ) {
    this.finalizations = pools.map(() => 'not-started');
  }
  snapshot(): FixtureCleanupSnapshot {
    const pools = this.pools.map((pool) => pool.cleanupStatus());
    return {
      closeSettled: this.closeSettled,
      finalizations: [...this.finalizations],
      pools,
      process: { ...this.processEvidence.observed },
      failures: [
        ...new Set([
          ...this.failures,
          ...this.lifecycleErrors,
          ...this.pools.flatMap((pool) => pool.failures),
        ]),
      ],
      complete:
        this.closeSettled &&
        Object.values(this.processEvidence.observed).every(Boolean) &&
        this.finalizations.every((state) => state === 'fulfilled') &&
        pools.every((pool) => pool.delegates === 0 && pool.leases === 0 && pool.clients === 0),
    };
  }
  whenSettled(): Promise<void> {
    return this.settled;
  }
  record(error: unknown): void {
    this.failures.push(error);
  }
  startFinalizations(): Promise<void>[] {
    return this.pools.map((pool, index) => {
      this.finalizations[index] = 'pending';
      return pool.finalize().then(
        () => {
          this.finalizations[index] = 'fulfilled';
        },
        (error: unknown) => {
          this.record(error);
          this.finalizations[index] = 'rejected';
        },
      );
    });
  }
  markCloseSettled(finalizations: Promise<void>[]): void {
    this.closeSettled = true;
    // Rejected finalization is settled but remains visibly incomplete. Wait for
    // actual delegate, lease and client evidence rather than a timeout.
    void Promise.all([
      ...finalizations,
      this.processEvidence.settled,
      ...this.pools.map((pool) => pool.drained()),
      ...this.pools.map((pool) => pool.clientsEnded()),
    ]).then(() => {
      if (this.finalizations.every((state) => state === 'fulfilled')) this.resolveSettled();
    });
  }
}

// Observe each owned handle before startup can emit any lifecycle events.  An
// error is evidence of failure, never a substitute for a successful event.
export function observeSupervisorLifecycle(child: ChildProcess) {
  const errors: unknown[] = [];
  const evidence = new ProcessEvidence(errors);
  const observed = {
    exit: false,
    stderrEnd: false,
    stderrClose: false,
    ipc: false,
  };
  let finishIpc!: () => void;
  let finishStderr!: () => void;
  let finishSpawnFailure!: () => void;
  const ipcDisconnected = new Promise<void>((resolve) => {
    finishIpc = resolve;
    child.once('disconnect', () => {
      observed.ipc = true;
      evidence.event('ipc');
      resolve();
    });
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
      observed.stderrEnd = true;
      evidence.event('stderrEnd');
    });
    stderr.once('close', () => {
      observed.stderrClose = true;
      evidence.event('stderrClose');
      if (!ended)
        errors.push(new Error('disposable PostgreSQL supervisor stderr closed before end'));
      resolve();
    });
    stderr.on('error', (error) => {
      errors.push(error);
      resolve();
    });
  });
  const supervisorExited = new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>((resolve) => {
    finishSpawnFailure = () => resolve({ code: null, signal: null });
    child.once('exit', (code, signal) => {
      observed.exit = true;
      evidence.event('exit');
      resolve({ code, signal });
    });
  });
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
  return {
    supervisorExited,
    ipcDisconnected,
    stderrClosed,
    errors,
    observed,
    evidence,
    ipcFailed: finishIpc,
  };
}

// Bound each phase without treating a timer or signal delivery as exit evidence.
export async function awaitSupervisorShutdown(
  child: ChildProcess,
  lifecycle: ReturnType<typeof observeSupervisorLifecycle>,
  failures: unknown[],
): Promise<void> {
  let exited = false;
  const exit = lifecycle.supervisorExited.then((result) => {
    exited = true;
    return result;
  });
  const evidence = Promise.all([exit, lifecycle.stderrClosed, lifecycle.ipcDisconnected]);
  const wait = async (promise: Promise<unknown>, ms: number): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    try {
      return await Promise.race([promise.then(() => true), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  if (!(await wait(exit, CONTROLLER_SHUTDOWN_MS))) {
    failures.push(new Error('disposable PostgreSQL supervisor exit timed out'));
    // ChildProcess.kill targets only the forked child; never signal a PID or group.
    try {
      if (child.exitCode === null && child.signalCode === null && !child.kill('SIGTERM'))
        failures.push(new Error('disposable PostgreSQL supervisor SIGTERM was not delivered'));
    } catch (error) {
      failures.push(error);
    }
    if (!(await wait(exit, SHUTDOWN_BUDGETS.supervisorExitMs))) {
      try {
        if (child.exitCode === null && child.signalCode === null && !child.kill('SIGKILL'))
          failures.push(new Error('disposable PostgreSQL supervisor SIGKILL was not delivered'));
      } catch (error) {
        failures.push(error);
      }
      await wait(exit, SHUTDOWN_BUDGETS.supervisorExitMs);
    }
  }
  await wait(evidence, SHUTDOWN_BUDGETS.stdioMs);
  const { observed } = lifecycle;
  if (!observed.exit || !observed.stderrEnd || !observed.stderrClose || !observed.ipc)
    failures.push(
      new Error(
        `disposable PostgreSQL supervisor shutdown incomplete (exit=${observed.exit}, stderr=${observed.stderrEnd && observed.stderrClose}, ipc=${observed.ipc})`,
      ),
    );
  if (exited) {
    const result = await exit;
    if (
      result.code !== 0 &&
      !failures.some(
        (error) => error instanceof Error && error.message.includes('supervisor exited early'),
      )
    )
      failures.push(
        new Error(`disposable PostgreSQL supervisor exited (${result.code}, ${result.signal})`),
      );
  }
}

export async function startDisposablePostgres(
  options: { temporaryDirectory?: string } = {},
): Promise<DisposablePostgres> {
  const script = fileURLToPath(new URL('./disposable-postgres-supervisor.mjs', import.meta.url));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
  // The supervisor and watchdog create and validate their ctrpg-* root beneath TMPDIR.
  if (options.temporaryDirectory !== undefined) env['TMPDIR'] = options.temporaryDirectory;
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
    lifecycle.evidence.data(text);
    const window = telemetryTail + text;
    for (const marker of markers) if (window.includes(marker)) observedMarkers.add(marker);
    telemetryTail = window.slice(-Math.max(...markers.map((marker) => marker.length - 1)));
    phases.add(text);
  });
  type StartupOutcome =
    | { kind: 'message'; value: ReturnType<typeof supervisorMessage> }
    | { kind: 'child-error'; error: Error }
    | { kind: 'early-exit'; code: number | null };
  const outcome = await new Promise<StartupOutcome>((resolve) => {
    const settle = (value: StartupOutcome) => {
      child.removeListener('message', onMessage);
      child.removeListener('error', onError);
      child.removeListener('exit', onExit);
      resolve(value);
    };
    const onMessage = (message: unknown) =>
      settle({ kind: 'message', value: supervisorMessage(message) });
    const onError = (error: Error) => settle({ kind: 'child-error', error });
    const onExit = (code: number | null) => settle({ kind: 'early-exit', code });
    child.once('message', onMessage);
    child.once('error', onError);
    child.once('exit', onExit);
  });
  const startup = outcome.kind === 'message' ? outcome.value : undefined;
  if (!startup || startup.kind !== 'startup') {
    const failures: unknown[] = [];
    if (child.connected) {
      try {
        child.disconnect();
      } catch (error) {
        failures.push(error);
        lifecycle.ipcFailed();
      }
    }
    await awaitSupervisorShutdown(child, lifecycle, failures);
    const error =
      outcome.kind === 'child-error'
        ? outcome.error
        : outcome.kind === 'early-exit'
          ? new Error(
              `disposable PostgreSQL supervisor exited (${outcome.code}) [startup diagnostics: {"spawn":"unavailable","exit":"unavailable","reason":"unavailable"}]`,
            )
          : new Error(
              `Error: ${startup?.kind === 'error' ? startup.error : 'disposable PostgreSQL startup failed'} [startup diagnostics: ${JSON.stringify(startup?.kind === 'error' ? startup.diagnostics : {})}]`,
            );
    // These references remain live after rejection: timeout is not exit evidence.
    throw Object.assign(error, {
      ...(startup?.kind === 'error' && startup.storage ? { storage: startup.storage } : {}),
      cleanup: {
        failures,
        lifecycleErrors: lifecycle.errors,
        evidence: lifecycle.evidence,
      },
    });
  }
  const admin = new OwnedFixturePool({
    ...startup.admin,
    connectionTimeoutMillis: 1000,
  });
  const worker = new OwnedFixturePool(startup.worker);
  const operations = new OwnedFixturePool(startup.worker);
  const pools = [admin, worker, operations];
  const cleanupOutcome = new FixtureCleanupOutcome(pools, lifecycle.errors, lifecycle.evidence);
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
      for (const pool of pools) pool.cancelPending();
      try {
        await Promise.race([Promise.all(pools.map((pool) => pool.drained())), deadline]);
      } catch (error) {
        failures.push(error);
      }
      // Schedule every finalization, even after timeout. Each pool waits for its
      // own native delegates, so pending callbacks remain able to release.
      const finalizations = cleanupOutcome.startFinalizations();
      try {
        await Promise.race([Promise.all(finalizations), deadline]);
        await Promise.race([Promise.all(pools.map((pool) => pool.clientsEnded())), deadline]);
      } catch (error) {
        if (!failures.includes(error)) failures.push(error);
      } finally {
        if (timer) clearTimeout(timer);
      }

      const finalized = cleanupOutcome
        .snapshot()
        .finalizations.filter((state) => state !== 'pending').length;
      if (finalized !== pools.length)
        failures.push(
          new Error(`fixture pool finalization incomplete (${finalized}/${pools.length})`),
        );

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
      await awaitSupervisorShutdown(child, lifecycle, failures);
      lifecycle.evidence.watchRoot(dirname(String(startup.worker.host)));
      if (existsSync(dirname(String(startup.worker.host))))
        failures.push(new Error('disposable PostgreSQL root cleanup incomplete'));
      if (observedMarkers.size !== markers.length) {
        failures.push(new Error('disposable PostgreSQL shutdown evidence incomplete'));
      }
      failures.push(...cleanupOutcome.snapshot().failures);
      for (const failure of failures) cleanupOutcome.record(failure);
      cleanupOutcome.markCloseSettled(finalizations);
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
    cleanupOutcome,
    close,
  };
}
