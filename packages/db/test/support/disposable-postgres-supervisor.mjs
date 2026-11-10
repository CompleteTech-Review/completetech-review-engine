import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { promisify } from 'node:util';
import pg from 'pg';

// This process owns this entire cluster. The IPC channel is its lease: an
// unexpected controller exit closes the channel and triggers fast shutdown.
const execute = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), 'ctrpg-'));
const data = join(root, 'data');
const socket = join(root, 'socket');
const passwordFile = join(root, 'password');
const adminPassword = randomBytes(32).toString('hex');
const workerPassword = randomBytes(32).toString('hex');
const schema = `ctr_fixture_${randomBytes(16).toString('hex')}`;
let server;
let pool;
let closing = false;
let initializing = true;
let stopRequested = false;

async function shutdown() {
  if (closing) return;
  closing = true;
  if (pool) await pool.end().catch(() => {});
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGINT'); // Fast shutdown terminates clients and rolls back their transactions.
    await new Promise((resolve) => {
      const timer = setTimeout(() => server.kill('SIGKILL'), 10000);
      server.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  await rm(root, { recursive: true, force: true });
  if (process.connected) process.disconnect();
}

function requestStop() {
  stopRequested = true;
  if (!initializing) void shutdown();
}
process.on('disconnect', requestStop);
process.on('SIGTERM', requestStop);
process.on('SIGINT', requestStop);
process.on('uncaughtException', (error) => {
  process.stderr.write(`supervisor exception: ${error.name} ${error.code ?? ''}\n`);
  process.exitCode = 1;
  void shutdown();
});

try {
  const bin =
    process.env.CTR_TEST_PG_BINDIR || (await execute('pg_config', ['--bindir'])).stdout.trim();
  if (!bin.startsWith('/')) throw new Error('PostgreSQL binary directory must be absolute');
  await mkdir(socket, { mode: 0o700 });
  await writeFile(passwordFile, `${adminPassword}\n`, { mode: 0o600 });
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
    ],
    { timeout: 30000 },
  );
  await unlink(passwordFile);
  if (stopRequested) throw new Error('fixture controller disconnected');
  server = spawn(
    join(bin, 'postgres'),
    ['-D', data, '-k', socket, '-c', 'listen_addresses=', '-c', 'unix_socket_permissions=0700'],
    { stdio: 'ignore' },
  );
  server.on('error', () => {
    process.exitCode = 1;
    requestStop();
  });
  server.on('exit', () => {
    if (!closing) {
      process.exitCode = 1;
      requestStop();
    }
  });
  const admin = { host: socket, database: 'postgres', user: 'ctr_admin', password: adminPassword };
  pool = new pg.Pool(admin);
  pool.on('error', (error) => {
    if (!closing) {
      process.stderr.write(`supervisor database error: ${error.name} ${error.code ?? ''}\n`);
      process.exitCode = 1;
      void shutdown();
    }
  });
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (stopRequested || server.exitCode !== null)
      throw new Error('disposable PostgreSQL exited during startup');
    try {
      await pool.query('SELECT 1');
      ready = true;
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  if (!ready) throw new Error('disposable PostgreSQL did not start');
  // Password and schema are generated here using a restricted alphabet.
  await pool.query(`CREATE ROLE ctr LOGIN PASSWORD '${workerPassword}'`);
  await pool.query('REVOKE CREATE ON DATABASE postgres FROM PUBLIC');
  await pool.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  await pool.query('CREATE EXTENSION btree_gist WITH SCHEMA public');
  await pool.query(`CREATE SCHEMA "${schema}" AUTHORIZATION ctr`);
  if (!process.connected || stopRequested) throw new Error('fixture controller disconnected');
  process.send({ admin, worker: { ...admin, user: 'ctr', password: workerPassword }, schema });
  initializing = false;
  if (stopRequested) await shutdown();
} catch (error) {
  if (process.connected) process.send({ error: String(error) });
  await shutdown();
  process.exitCode = 1;
}
