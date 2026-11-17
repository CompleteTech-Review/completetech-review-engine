import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import pg from 'pg';
import { createSupervisorLifecycle } from './fixture-supervisor-lifecycle.mjs';
import { createSupervisorPool } from './fixture-supervisor-pool.mjs';
import {
  fixedError,
  safeSend,
  startupDiagnostics,
  storageDiagnosis,
  watchdogMessage,
} from './disposable-postgres-diagnostics.mjs';

// Losing the controller's diagnostic pipe must not interrupt owned cleanup.
process.stderr.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});

const watchdog = fork(
  fileURLToPath(new URL('./disposable-postgres-watchdog.mjs', import.meta.url)),
  [],
  { execArgv: [], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] },
);
// Only these fixed labels are forwarded; watchdog diagnostics may contain secrets.
let watchdogPhaseBuffer = '';
const watchdogPhasesForwarded = new Set();
watchdog.stderr?.on('data', (chunk) => {
  watchdogPhaseBuffer = (watchdogPhaseBuffer + String(chunk)).slice(-2048);
  const lines = watchdogPhaseBuffer.split('\n');
  watchdogPhaseBuffer = lines.pop();
  for (const line of lines) {
    if (
      /^CTR_FIXTURE_PHASE watchdog (stop|sigint|sigkill|server-exit|remove-start|remove-end)$/.test(
        line,
      ) &&
      !watchdogPhasesForwarded.has(line)
    ) {
      watchdogPhasesForwarded.add(line);
      process.stderr.write(`${line}\n`);
    }
  }
});
const phasesEmitted = new Set();
const phase = (label) => {
  if (!phasesEmitted.has(label)) {
    phasesEmitted.add(label);
    process.stderr.write(`CTR_FIXTURE_PHASE supervisor ${label}\n`);
  }
};
const workerPassword = randomBytes(32).toString('hex');
const schema = `ctr_fixture_${randomBytes(16).toString('hex')}`;
const diagnostics = startupDiagnostics();
diagnostics.phase('watchdog-start');
let pool;
let setupPool;
let ownedRoot;
let serverPid;
// An error without a PID means fork failed and there will be no exit event.
// Errors from a child with a PID do not release ownership of that child.
let watchdogError = false;
let watchdogFailedSpawn = false;
let lifecycle;
let resolveWatchdog;
const watchdogSettled = new Promise((resolve) => {
  resolveWatchdog = resolve;
  watchdog.once('exit', () => resolve('exit'));
});
watchdog.on('error', () => {
  watchdogError = true;
  if (watchdog.pid === undefined || watchdog.pid === null) {
    watchdogFailedSpawn = true;
    resolveWatchdog('failed-spawn');
  }
  process.exitCode = 1;
  if (lifecycle) void stop('watchdog-error');
});
async function recoverKilledWatchdog() {
  if (!ownedRoot || !serverPid) return;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    let command;
    try {
      command = await readFile(`/proc/${serverPid}/cmdline`, 'utf8');
    } catch {
      break;
    }
    if (!command.includes(`\0${join(ownedRoot, 'data')}\0`)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  let command = '';
  try {
    command = await readFile(`/proc/${serverPid}/cmdline`, 'utf8');
  } catch {
    // A missing process is already stopped.
  }
  if (command.includes(`\0${join(ownedRoot, 'data')}\0`))
    throw new Error('owned postmaster did not stop after watchdog termination');
  await rm(ownedRoot, { recursive: true, force: true });
}
lifecycle = createSupervisorLifecycle({
  phase,
  failure: () => {
    process.exitCode = 1;
    process.stderr.write('CTR_FIXTURE supervisor cleanup failed\n');
  },
  endPool: () => setupPool?.end(),
  stopWatchdog: async () => {
    if (watchdog.exitCode === null && watchdog.signalCode === null) {
      phase('watchdog-disconnect');
      if (watchdog.connected) watchdog.disconnect();
    }
    const settlement = await watchdogSettled;
    if (settlement === 'exit') phase('watchdog-exit');
    if (settlement === 'exit' && watchdog.signalCode) await recoverKilledWatchdog();
    if (watchdogFailedSpawn || watchdogError || watchdog.signalCode || watchdog.exitCode !== 0)
      throw new Error('disposable PostgreSQL watchdog cleanup failed');
  },
  disconnect: () => {
    if (process.connected) process.disconnect();
  },
});
function stop(trigger) {
  diagnostics.trigger(trigger);
  phase('stop');
  return lifecycle.stop();
}
const check = () => {
  if (
    lifecycle.stopping ||
    !process.connected ||
    watchdog.exitCode !== null ||
    watchdog.signalCode !== null
  )
    throw new Error('disposable PostgreSQL exited during startup');
};
process.on('disconnect', () => stop('controller-disconnect'));
process.on('SIGTERM', () => stop('sigterm'));
process.on('SIGINT', () => stop('sigint'));
try {
  const startup = await new Promise((resolve, reject) => {
    watchdog.on('message', (message) => {
      const parsed = watchdogMessage(message, diagnostics);
      if (parsed.kind === 'telemetry') return;
      if (parsed.kind === 'startup') resolve(parsed);
      else
        reject(
          Object.assign(new Error('disposable PostgreSQL watchdog startup failed'), {
            storage: parsed.storage,
          }),
        );
    });
    watchdog.once('error', reject);
    watchdog.once('exit', () => reject(new Error('disposable PostgreSQL watchdog startup failed')));
  });
  const { serverPid: pid, admin } = startup;
  const root = dirname(admin.host);
  if (
    dirname(root) !== tmpdir() ||
    !/^ctrpg-[A-Za-z0-9]+$/.test(root.slice(dirname(root).length + 1))
  )
    throw new Error('invalid owned PostgreSQL root');
  ownedRoot = root;
  serverPid = pid;
  watchdog.on('exit', () => {
    if (!lifecycle.stopping) {
      process.exitCode = 1;
      stop('watchdog-exit');
    }
  });
  check();
  setupPool = createSupervisorPool(pg, admin, () => {
    process.exitCode = 1;
    stop('pool-error');
  });
  pool = setupPool.pool;
  diagnostics.phase('readiness');
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    check();
    try {
      await pool.query('SELECT 1');
      check();
      ready = true;
      break;
    } catch (error) {
      diagnostics.readiness(error);
      if (storageDiagnosis(error)) throw error;
      check();
      await new Promise((resolve) => setTimeout(resolve, 50));
      check();
    }
  }
  if (!ready) throw new Error('disposable PostgreSQL did not start');
  diagnostics.phase('setup');
  await pool.query(`CREATE ROLE ctr LOGIN PASSWORD '${workerPassword}'`);
  check();
  await pool.query('REVOKE CREATE ON DATABASE postgres FROM PUBLIC');
  check();
  await pool.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  check();
  await pool.query('CREATE EXTENSION btree_gist WITH SCHEMA public');
  check();
  await pool.query(`CREATE SCHEMA "${schema}" AUTHORIZATION ctr`);
  check();
  process.send({
    type: 'startup',
    admin,
    worker: { ...admin, user: 'ctr', password: workerPassword },
    schema,
    supervisorPid: process.pid,
    watchdogPid: watchdog.pid,
    serverPid,
  });
  diagnostics.phase('complete');
} catch (error) {
  const storage = storageDiagnosis(error);
  safeSend(process, {
    type: 'error',
    error: fixedError(error),
    ...(storage ? { storage } : {}),
    diagnostics: diagnostics.snapshot(),
  });
  process.exitCode = 1;
  void stop('startup-error');
} finally {
  lifecycle.finishInitialization();
}
