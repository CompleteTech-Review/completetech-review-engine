import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import {
  classifyStorageFailure,
  safeSend,
  storageDiagnosis,
} from './disposable-postgres-diagnostics.mjs';
import { createWatchdogLifecycle } from './fixture-watchdog-lifecycle.mjs';

process.stderr.on('error', (error) => {
  if (error.code !== 'EPIPE') throw error;
});
const phasesEmitted = new Set();
const phase = (label) => {
  if (!phasesEmitted.has(label)) {
    phasesEmitted.add(label);
    process.stderr.write(`CTR_FIXTURE_PHASE watchdog ${label}\n`);
  }
};
const failure = () => {
  process.exitCode = 1;
  process.stderr.write('CTR_FIXTURE watchdog cleanup failed\n');
};
const lifecycle = createWatchdogLifecycle({
  phase,
  failure,
  remove: (root) => rm(root, { recursive: true, force: true }),
  disconnect: () => {
    if (process.connected) process.disconnect();
  },
});
const stop = () => {
  lifecycle.stop().then((result) => {
    if (!result.complete) failure();
  }, failure);
};
process.on('disconnect', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
const check = () => {
  if (lifecycle.stopping || !process.connected) throw new Error('supervisor disconnected');
};
// Only this execFile child is cancellable; its callback proves completion.
const execute = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    const child = execFile(file, args, options, (error, stdout, stderr) => {
      lifecycle.setOperation(undefined);
      if (error) {
        // initdb reports filesystem write failures in stderr and typically exits with code 1.
        reject(
          Object.assign(error, {
            storage: storageDiagnosis(error) ?? classifyStorageFailure(stderr),
          }),
        );
      } else resolve(stdout);
    });
    lifecycle.setOperation(child);
  });
try {
  const bin = process.env.CTR_TEST_PG_BINDIR || (await execute('pg_config', ['--bindir'])).trim();
  if (!bin.startsWith('/')) throw new Error('PostgreSQL binary directory must be absolute');
  check();
  const root = await mkdtemp(join(tmpdir(), 'ctrpg-'));
  lifecycle.setRoot(root);
  check();
  const data = join(root, 'data');
  const socket = join(root, 'socket');
  const passwordFile = join(root, 'password');
  const password = randomBytes(32).toString('hex');
  await mkdir(socket, { mode: 0o700 });
  check();
  await writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
  check();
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
    { timeout: 30000, env: { ...process.env, LC_ALL: 'C' } },
  );
  check();
  await unlink(passwordFile);
  check();
  const server = spawn(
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
      // Four concurrent migration rollbacks can hold catalog and relation
      // locks across many schemas at once. Size only the disposable server.
      '-c',
      'max_locks_per_transaction=256',
      // Disposable cluster, removed after use: durability only costs fsync latency.
      '-c',
      'fsync=off',
      '-c',
      'synchronous_commit=off',
      '-c',
      'full_page_writes=off',
    ],
    { stdio: 'ignore' },
  );
  let spawnReported = false;
  const exited = new Promise((resolve) => {
    server.once('exit', (code, signal) => {
      safeSend(process, { type: 'telemetry', event: 'exit', code, signal });
      resolve(true);
      if (!lifecycle.stopping) {
        process.exitCode = 1;
        stop();
      }
    });
    server.on('error', () => {
      if (!spawnReported) {
        spawnReported = true;
        safeSend(process, { type: 'telemetry', event: 'spawn-error' });
      }
      // A failed spawn with no pid cannot produce a postmaster or an exit event.
      if (!server.pid) resolve(false);
      process.exitCode = 1;
      stop();
    });
  });
  lifecycle.setServer(server, exited);
  server.on('spawn', () => {
    spawnReported = true;
    safeSend(process, { type: 'telemetry', event: 'spawn' });
  });
  check();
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
} catch (error) {
  const storage = storageDiagnosis(error);
  safeSend(process, { type: 'error', ...(storage ? { storage } : {}) });
  process.exitCode = 1;
  stop();
} finally {
  lifecycle.finishInitialization();
}
