import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import pg from 'pg';
import { startupDiagnostics } from './disposable-postgres-diagnostics.mjs';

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
let closing = false;
let initializing = true;
let stopRequested = false;
let ownedRoot;
let serverPid;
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
async function shutdown() {
  if (closing) return;
  closing = true;
  phase('pool-start');
  if (pool) await pool.end().catch(() => {});
  phase('pool-end');
  if (watchdog.exitCode === null && watchdog.signalCode === null) {
    const exited = new Promise((resolve) => watchdog.once('exit', resolve));
    phase('watchdog-disconnect');
    if (watchdog.connected) watchdog.disconnect();
    await exited;
    phase('watchdog-exit');
  }
  if (watchdog.signalCode) await recoverKilledWatchdog();
  phase('shutdown-end');
  if (process.connected) process.disconnect();
}
function stop(trigger) {
  diagnostics.trigger(trigger);
  phase('stop');
  stopRequested = true;
  if (!initializing) void shutdown();
}
process.on('disconnect', () => stop('controller-disconnect'));
process.on('SIGTERM', () => stop('sigterm'));
process.on('SIGINT', () => stop('sigint'));
try {
  const startup = await new Promise((resolve, reject) => {
    watchdog.once('message', (message) =>
      message.error ? reject(new Error('disposable PostgreSQL watchdog startup failed')) : resolve(message),
    );
    watchdog.once('error', reject);
    watchdog.once('exit', (code) => reject(new Error(`PostgreSQL watchdog exited (${code})`)));
  });
  watchdog.on('message', (message) => diagnostics.postmaster(message));
  const { serverPid: pid, ...admin } = startup;
  const root = dirname(admin.host);
  if (
    dirname(root) !== tmpdir() ||
    !/^ctrpg-[A-Za-z0-9]+$/.test(root.slice(dirname(root).length + 1))
  )
    throw new Error('invalid owned PostgreSQL root');
  ownedRoot = root;
  serverPid = pid;
  watchdog.on('exit', () => {
    if (!closing) {
      process.exitCode = 1;
      stop('watchdog-exit');
    }
  });
  if (stopRequested || !process.connected) throw new Error('fixture controller disconnected');
  pool = new pg.Pool(admin);
  pool.on('error', () => {
    if (!closing) {
      process.exitCode = 1;
      stop('pool-error');
    }
  });
  diagnostics.phase('readiness');
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (stopRequested || watchdog.exitCode !== null)
      throw new Error('disposable PostgreSQL exited during startup');
    try {
      await pool.query('SELECT 1');
      ready = true;
      break;
    } catch (error) {
      diagnostics.readiness(error);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  if (!ready) throw new Error('disposable PostgreSQL did not start');
  diagnostics.phase('setup');
  await pool.query(`CREATE ROLE ctr LOGIN PASSWORD '${workerPassword}'`);
  await pool.query('REVOKE CREATE ON DATABASE postgres FROM PUBLIC');
  await pool.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await pool.query('CREATE EXTENSION btree_gist WITH SCHEMA public');
  await pool.query(`CREATE SCHEMA "${schema}" AUTHORIZATION ctr`);
  if (!process.connected || stopRequested) throw new Error('fixture controller disconnected');
  process.send({
    admin,
    worker: { ...admin, user: 'ctr', password: workerPassword },
    schema,
    supervisorPid: process.pid,
    watchdogPid: watchdog.pid,
    serverPid,
  });
  diagnostics.phase('complete');
  initializing = false;
  if (stopRequested) await shutdown();
} catch (error) {
  const known = error instanceof Error && [
    'disposable PostgreSQL exited during startup',
    'disposable PostgreSQL did not start',
    'fixture controller disconnected',
    'disposable PostgreSQL watchdog startup failed',
    'invalid owned PostgreSQL root',
  ].includes(error.message) ? error.message : 'disposable PostgreSQL startup failed';
  if (process.connected) process.send({ error: known, diagnostics: diagnostics.snapshot() });
  await shutdown();
  process.exitCode = 1;
}
