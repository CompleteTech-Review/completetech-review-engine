import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { promisify } from 'node:util';
import { safeSend } from './disposable-postgres-diagnostics.mjs';

// This process directly owns the postmaster. It survives supervisor SIGKILL
// and disposes the exact cluster when the supervisor's IPC channel closes.
// The supervisor may die before cleanup. Lost phase telemetry must not interrupt it.
process.stderr.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});
const execute = promisify(execFile);
const phasesEmitted = new Set();
const phase = (label) => {
  if (!phasesEmitted.has(label)) {
    phasesEmitted.add(label);
    process.stderr.write(`CTR_FIXTURE_PHASE watchdog ${label}\n`);
  }
};
let root;
let server;
let stopping = false;
let initializing = true;
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    phase('sigint');
    server.kill('SIGINT');
    const timer = setTimeout(() => {
      phase('sigkill');
      server.kill('SIGKILL');
    }, 10000);
    await exited;
    phase('server-exit');
    clearTimeout(timer);
  }
  phase('remove-start');
  if (root) await rm(root, { recursive: true, force: true });
  phase('remove-end');
  if (process.connected) process.disconnect();
}
function stop() {
  phase('stop');
  stopping = true;
  if (!initializing) void close();
}
process.on('disconnect', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
try {
  const bin =
    process.env.CTR_TEST_PG_BINDIR || (await execute('pg_config', ['--bindir'])).stdout.trim();
  if (!bin.startsWith('/')) throw new Error('PostgreSQL binary directory must be absolute');
  if (!process.connected || stopping) throw new Error('supervisor disconnected');
  root = await mkdtemp(join(tmpdir(), 'ctrpg-'));
  const data = join(root, 'data');
  const socket = join(root, 'socket');
  const passwordFile = join(root, 'password');
  const password = randomBytes(32).toString('hex');
  await mkdir(socket, { mode: 0o700 });
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  await execute(
    join(bin, 'initdb'),
    [
      '-D',
      data,
      '-U',
      'ctr_admin',
      '--pwfile',
      passwordFile,
      '--auth-local=scram-sha-256',
      '--auth-host=scram-sha-256',
      '--no-sync',
      '--encoding=UTF8',
      '--locale=C',
    ],
    { timeout: 30000 },
  );
  await unlink(passwordFile);
  if (!process.connected || stopping) throw new Error('supervisor disconnected');
  server = spawn(
    'setpriv',
    [
      '--pdeathsig',
      'INT',
      join(bin, 'postgres'),
      '-D',
      data,
      '-k',
      socket,
      '-c',
      'listen_addresses=',
      '-c',
      'unix_socket_permissions=0700',
      '-c',
      'timezone=UTC',
      '-c',
      'datestyle=ISO,MDY',
    ],
    { stdio: 'ignore' },
  );
  let spawnReported = false;
  server.on('spawn', () => {
    spawnReported = true;
    safeSend(process, { type: 'telemetry', event: 'spawn' });
  });
  server.on('error', () => {
    if (!spawnReported) {
      spawnReported = true;
      safeSend(process, { type: 'telemetry', event: 'spawn-error' });
    }
    process.exitCode = 1;
    stop();
  });
  server.on('exit', (code, signal) => {
    safeSend(process, { type: 'telemetry', event: 'exit', code, signal });
    if (!closing) {
      process.exitCode = 1;
      stop();
    }
  });
  if (!process.connected || stopping) throw new Error('supervisor disconnected');
  process.send({
    type: 'startup',
    host: socket,
    database: 'postgres',
    user: 'ctr_admin',
    password,
    port: 5432,
    ssl: false,
    client_encoding: 'UTF8',
    options:
      '-c TimeZone=UTC -c DateStyle=ISO,MDY -c IntervalStyle=postgres -c extra_float_digits=1 -c bytea_output=hex',
    serverPid: server.pid,
  });
  initializing = false;
  if (stopping) await close();
} catch (error) {
  safeSend(process, { type: 'error' });
  await close();
  process.exitCode = 1;
}
