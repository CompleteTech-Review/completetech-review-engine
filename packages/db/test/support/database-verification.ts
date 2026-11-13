import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, realpath, rmdir, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { startDisposablePostgres, type DisposablePostgres } from './disposable-postgres.js';

const LOG_BYTES = 65_536;
const MIN_FREE_BYTES = 512 * 1024 * 1024;

export interface VerificationPhase {
  readonly name: string;
  readonly args: readonly string[];
  readonly expectedOutput?: RegExp;
}

/** Fixed gate, not a caller-supplied shell command. Run from packages/db. */
export const DATABASE_VERIFICATION_PHASES: readonly VerificationPhase[] = [
  { name: 'inventory', args: ['exec', 'tsx', 'test/support/catalog-baseline.ts', '--inventory'] },
  { name: 'tests', args: ['exec', 'vitest', 'run', '--maxWorkers=2'] },
  { name: 'catalog', args: ['exec', 'tsx', 'test/support/catalog-baseline.ts', '--check'] },
  { name: 'idempotency', args: ['run', 'audit:idempotency'] },
  { name: 'migrations', args: ['run', 'migrate'] },
  {
    name: 'fixtures-first',
    args: ['run', 'fixtures:billing', '--target', 'ci'],
    expectedOutput:
      /billing fixtures loaded in schema public \(ci target\): [1-9][0-9]* row\(s\) inserted/,
  },
  {
    name: 'fixtures-repeat',
    args: ['run', 'fixtures:billing', '--target', 'ci'],
    expectedOutput:
      /billing fixtures already present in schema public \(ci target\): 0 row\(s\) inserted/,
  },
];

export interface VerificationOptions {
  readonly cwd: string;
  readonly evidenceParent: string;
  readonly temporaryParent?: string;
  readonly signal?: AbortSignal;
  readonly phaseTimeoutMs?: number;
}

/** Ports allow deterministic lifecycle tests; the CLI always uses the fixed gate above. */
export interface VerificationPorts {
  readonly start?: typeof startDisposablePostgres;
  readonly phases?: readonly VerificationPhase[];
  readonly executable?: string;
}

export function connectionUrl(cluster: DisposablePostgres): string {
  const config = cluster.admin.options;
  const url = new URL('postgres://localhost/postgres');
  url.username = String(config.user);
  url.password = String(config.password);
  url.searchParams.set('host', String(config.host));
  url.searchParams.set('port', String(config.port ?? 5432));
  return url.href;
}

function redact(text: string, values: readonly string[]): string {
  // Remove ANSI CSI sequences before matching secrets, then drop non-printing
  // controls without embedding literal control ranges in a regular expression.
  const escape = String.fromCharCode(27);
  let clean = text.replace(new RegExp(`${escape}\\[[0-?]*[ -/]*[@-~]`, 'g'), '');
  clean = [...clean]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return (code >= 32 && code !== 127) || code === 9 || code === 10;
    })
    .join('');
  for (const value of values
    .filter((value) => value.length > 0)
    .sort((a, b) => b.length - a.length))
    clean = clean.split(value).join('[redacted]');
  return clean.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[database URL redacted]');
}

class VerificationFailure extends Error {
  constructor(readonly category: string) {
    super(`database verification ${category}`);
  }
}

function storageFailure(text: string): string | undefined {
  if (/EDQUOT|disk quota exceeded/i.test(text)) return 'user-quota-exhausted';
  if (/ENOSPC|no space left on device/i.test(text)) return 'filesystem-capacity-exhausted';
  return undefined;
}

function failureCategory(error: unknown): string {
  if (error instanceof VerificationFailure) return error.category;
  const message = error instanceof Error ? error.message : '';
  if (/quota|EDQUOT/i.test(message)) return 'user-quota-exhausted';
  if (/ENOSPC|no space left/i.test(message)) return 'filesystem-capacity-exhausted';
  if (/cancelled/i.test(message)) return 'cancelled';
  if (/timeout/i.test(message)) return 'timeout';
  return 'verification-failed';
}

export async function temporaryCapacity(parent: string): Promise<{
  filesystemAvailableBytes: number;
  filesystemAvailableInodes: number;
  userQuota: 'not-measured';
}> {
  const stats = await statfs(parent);
  return {
    filesystemAvailableBytes: stats.bavail * stats.bsize,
    filesystemAvailableInodes: stats.ffree,
    // Node exposes statfs, not per-user quota. Free space is never quota proof.
    userQuota: 'not-measured',
  };
}

async function runPhase(
  phase: VerificationPhase,
  options: VerificationOptions,
  evidence: string,
  env: NodeJS.ProcessEnv,
  secrets: readonly string[],
  executable: string,
): Promise<void> {
  if (options.signal?.aborted) throw new Error('database verification cancelled');
  const child = fork(
    fileURLToPath(new URL('./database-verification-phase.mjs', import.meta.url)),
    [],
    {
      cwd: options.cwd,
      env,
      execArgv: [],
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  let tail = Buffer.alloc(0);
  let outputBytes = 0;
  let diagnosticWindow = '';
  let storageCategory: string | undefined;
  const collect = (chunk: Buffer) => {
    outputBytes += chunk.length;
    // Preserve only a classification and a small boundary window, even when
    // the full diagnostic text must be omitted. Never throw raw child output.
    const diagnostic = diagnosticWindow + chunk.toString('utf8');
    const category = storageFailure(diagnostic);
    if (category === 'user-quota-exhausted' || storageCategory === undefined)
      storageCategory = category;
    diagnosticWindow = diagnostic.slice(-128);
    // Once the bound is exceeded, omit the entire text rather than retaining a
    // tail that could begin halfway through a credential or ANSI escape.
    tail = outputBytes <= LOG_BYTES ? Buffer.concat([tail, chunk]) : Buffer.alloc(0);
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);
  let stopReason: 'cancelled' | 'timeout' | undefined;
  let outcome:
    | {
        code: number | null;
        signal: NodeJS.Signals | null;
        spawnFailed: boolean;
        stopReason?: string;
      }
    | undefined;
  let ownershipFailed = false;
  let spawnFailed = false;
  const stop = (reason: 'cancelled' | 'timeout') => {
    stopReason ??= reason;
    if (child.connected) child.send({ stop: reason }, () => {});
  };
  child.on(
    'message',
    (message: { ready?: boolean; result?: typeof outcome; ownershipFailed?: boolean }) => {
      if (message.ready && child.connected) {
        if (stopReason) child.send({ stop: stopReason }, () => {});
        else child.send({ start: { executable, args: phase.args } }, () => {});
      }
      if (message.result) outcome = message.result;
      if (message.ownershipFailed) ownershipFailed = true;
    },
  );
  const onAbort = () => stop('cancelled');
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) stop('cancelled');
  const timeout = setTimeout(() => stop('timeout'), options.phaseTimeoutMs ?? 900_000);
  await new Promise<void>((done) => {
    child.once('error', () => {
      spawnFailed = true;
    });
    child.once('close', () => done());
  }).finally(() => {
    clearTimeout(timeout);
    options.signal?.removeEventListener('abort', onAbort);
  });
  const result = outcome ?? { code: null, signal: null, spawnFailed: true };
  spawnFailed ||= result.spawnFailed || ownershipFailed;
  if (result.stopReason === 'timeout' || result.stopReason === 'cancelled')
    stopReason ??= result.stopReason;
  let output = outputBytes > LOG_BYTES ? '' : redact(tail.toString('utf8'), secrets);
  const truncated = outputBytes > LOG_BYTES || Buffer.byteLength(output) > LOG_BYTES;
  if (truncated) output = '[output omitted: exceeded bounded diagnostic capacity]\n';
  const passed =
    !spawnFailed &&
    !stopReason &&
    result.code === 0 &&
    (!phase.expectedOutput || phase.expectedOutput.test(output));
  const category = passed
    ? undefined
    : (stopReason ??
      (spawnFailed ? 'phase-launch-failed' : (storageCategory ?? 'verification-failed')));
  await writeFile(join(evidence, `${phase.name}.log`), output, { mode: 0o600 });
  await writeFile(
    join(evidence, `${phase.name}.json`),
    JSON.stringify(
      {
        ...result,
        passed,
        spawnFailed,
        stopReason,
        supervisorStopReason: result.stopReason,
        failureCategory: category,
        outputBytes,
        retainedBytes: Buffer.byteLength(output),
        truncated,
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600 },
  );
  if (!passed) throw new VerificationFailure(category ?? 'verification-failed');
}

/** Byte budget for canonical parents; pure so boundary tests need no filesystem. */
export function assertTemporarySocketRoot(parent: string, verificationRoots: 1 | 2): void {
  if (
    Buffer.byteLength(
      join(
        parent,
        ...Array<string>(verificationRoots).fill('ctrverify-XXXXXX'),
        'ctrpg-XXXXXX',
        'socket',
        '.s.PGSQL.5432',
      ),
    ) > 100
  )
    throw new Error(
      'temporary root is too long for PostgreSQL sockets; choose a shorter directory',
    );
}

export async function runDatabaseVerification(
  options: VerificationOptions,
  ports: VerificationPorts = {},
): Promise<string> {
  const phases = ports.phases ?? DATABASE_VERIFICATION_PHASES;
  if (
    options.phaseTimeoutMs !== undefined &&
    (!Number.isInteger(options.phaseTimeoutMs) ||
      options.phaseTimeoutMs < 100 ||
      options.phaseTimeoutMs > 2_147_483_647)
  )
    throw new Error('invalid verification deadline');
  if (!isAbsolute(options.evidenceParent) || !isAbsolute(options.temporaryParent ?? tmpdir()))
    throw new Error('verification directories must be absolute');
  const parent = await realpath(options.temporaryParent ?? tmpdir());
  // The fixed gate's lifecycle tests create one more verification root.
  // Explicit test ports run only their bounded custom phases.
  assertTemporarySocketRoot(parent, ports.phases === undefined ? 2 : 1);
  await mkdir(options.evidenceParent, { recursive: true, mode: 0o700 });
  const evidence = await mkdtemp(join(await realpath(options.evidenceParent), 'run-'));
  const capacity = await temporaryCapacity(parent);
  await writeFile(join(evidence, 'capacity.json'), JSON.stringify(capacity, null, 2) + '\n', {
    mode: 0o600,
  });
  if (
    capacity.filesystemAvailableBytes < MIN_FREE_BYTES ||
    capacity.filesystemAvailableInodes < 1000
  )
    throw new Error(`insufficient temporary filesystem capacity; bounded evidence: ${evidence}`);
  const temporary = await mkdtemp(join(parent, 'ctrverify-'));
  let cluster: DisposablePostgres | undefined;
  let failure: unknown;
  try {
    if (options.signal?.aborted) throw new Error('database verification cancelled');
    cluster = await (ports.start ?? startDisposablePostgres)({
      temporaryDirectory: temporary,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const url = connectionUrl(cluster);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TMPDIR: temporary,
      DATABASE_URL: url,
      DB_TESTS_REQUIRED: '1',
      CTR_FIXTURE_TESTS: '1',
      CTR_DB_VERIFICATION_PHASE: '1',
      NODE_DISABLE_COMPILE_CACHE: '1',
      TSX_DISABLE_CACHE: '1',
    };
    for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
    const secrets = [
      url,
      String(cluster.admin.options.password),
      ...Object.entries(env)
        .filter(([key]) =>
          /(?:SECRET|TOKEN|PASSWORD|CREDENTIAL|(?:^|_)KEY(?:_|$)|DATABASE_URL)/i.test(key),
        )
        .map(([, value]) => value ?? ''),
    ];
    await writeFile(
      join(evidence, 'owned.json'),
      JSON.stringify(
        {
          temporary,
          clusterRoot: dirname(String(cluster.admin.options.host)),
          supervisorPid: cluster.supervisorPid,
          watchdogPid: cluster.watchdogPid,
          serverPid: cluster.serverPid,
        },
        null,
        2,
      ) + '\n',
      { mode: 0o600 },
    );
    for (const phase of phases)
      await runPhase(phase, options, evidence, env, secrets, ports.executable ?? 'pnpm');
  } catch (error) {
    failure = error;
  } finally {
    try {
      await cluster?.close();
    } catch {
      failure ??= new Error('owned database cleanup failed');
    }
    // Never delete cluster files after a failed shutdown. The watchdog remains their owner.
    const { readdir } = await import('node:fs/promises');
    const deadline = Date.now() + 12_000;
    while ((await readdir(temporary)).length > 0 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    const disposed = (await readdir(temporary)).length === 0;
    if (disposed) await rmdir(temporary);
    else failure ??= new Error('owned database temporary directory was not disposed');
    if (options.signal?.aborted) failure ??= new Error('database verification cancelled');
    const persistResult = () =>
      writeFile(
        join(evidence, 'result.json'),
        JSON.stringify(
          {
            passed: failure === undefined,
            phases: phases.map(({ name }) => name),
            failureCategory: failure === undefined ? undefined : failureCategory(failure),
            completed: new Date().toISOString(),
            dataRetention: disposed ? 'owned data disposed' : 'cleanup not confirmed',
          },
          null,
          2,
        ) + '\n',
        { mode: 0o600 },
      );
    await persistResult();
    // An abort can arrive while the final asynchronous write is pending.
    // Rewrite the provisional result before rejecting so archives stay truthful.
    if (options.signal?.aborted && failure === undefined) {
      failure = new VerificationFailure('cancelled');
      await persistResult();
    }
  }
  if (failure)
    throw new Error(
      `database verification failed (${failureCategory(failure)}); bounded evidence: ${evidence}`,
    );
  return evidence;
}

export function parseVerificationArguments(
  args: readonly string[],
  cwd: string,
): VerificationOptions {
  let temporaryParent: string | undefined;
  let evidenceParent = resolve(cwd, '../../.artifacts/db-verification');
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (
      !key ||
      !['--temp-root', '--archive-dir'].includes(key) ||
      !value ||
      value.startsWith('--') ||
      seen.has(key)
    )
      throw new Error(
        'usage: verify:owned [--temp-root <absolute directory>] [--archive-dir <absolute directory>]',
      );
    seen.add(key);
    if (key === '--temp-root') temporaryParent = value;
    else evidenceParent = value;
  }
  return { cwd, evidenceParent, ...(temporaryParent === undefined ? {} : { temporaryParent }) };
}
