import { spawn } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  classifyStorageFailure,
  storageDiagnosis,
  type StorageFailure,
} from './disposable-postgres-diagnostics.mjs';
import { ProcessEvidence, startDisposablePostgres } from './disposable-postgres.js';

/** Bytes of redacted output retained per phase: the first HEAD_BYTES and the last TAIL_BYTES. */
export const HEAD_BYTES = 16_384;
export const TAIL_BYTES = 49_152;
const LINE_BYTES = 4_096;
const MIN_FREE_BYTES = 512 * 1024 * 1024;
const MIN_FREE_INODES = 10_000;
const DEFAULT_KEEP_RUNS = 10;
const FINALIZED_MARKER = '.ctr-db-verification-finalized';
const phaseOwnerGuard = new URL('./database-verification-phase-owner.mjs', import.meta.url).href;
/** PostgreSQL's sun_path buffer is 108 bytes; keep a margin below it. */
export const SOCKET_PATH_LIMIT = 100;
/**
 * Default per-phase deadline. CI's whole database job is capped at 10 minutes, and its
 * full-suite step is the longest phase (about 8 minutes on a hosted runner), so 15 minutes
 * is roughly twice the observed time. Slower hosts raise it with --phase-timeout-minutes.
 */
export const PHASE_TIMEOUT_MS = 15 * 60_000;

export interface VerificationPhase {
  readonly name: string;
  /** Arguments to the current Node executable; never a shell command. */
  readonly args: readonly string[];
  readonly expectedOutput?: RegExp;
}

export interface VerificationShard {
  readonly index: number;
  readonly count: number;
}

const MAX_SHARDS = 16;

const tsx = ['--import', 'tsx'];
const vitest = 'node_modules/vitest/vitest.mjs';

/** The seven database phases. Build workspace dependencies first; run with packages/db as cwd. */
export const DATABASE_VERIFICATION_PHASES: readonly VerificationPhase[] = [
  { name: 'inventory', args: [...tsx, 'test/support/catalog-baseline.ts', '--inventory'] },
  { name: 'tests', args: [vitest, 'run', '--maxWorkers=2'] },
  { name: 'catalog', args: [...tsx, 'test/support/catalog-baseline.ts', '--check'] },
  { name: 'idempotency', args: [vitest, 'run', 'test/idempotency-audit.test.ts'] },
  { name: 'migrations', args: [...tsx, 'src/migrate.ts'] },
  {
    name: 'fixtures-first',
    args: [...tsx, 'src/load-billing-fixtures.ts', '--target', 'ci'],
    expectedOutput:
      /billing fixtures loaded in schema public \(ci target\): [1-9][0-9]* row\(s\) inserted/,
  },
  {
    name: 'fixtures-repeat',
    args: [...tsx, 'src/load-billing-fixtures.ts', '--target', 'ci'],
    expectedOutput:
      /billing fixtures already present in schema public \(ci target\): 0 row\(s\) inserted/,
  },
];

export function validateVerificationShard(shard: VerificationShard): VerificationShard {
  if (
    !Number.isInteger(shard.index) ||
    !Number.isInteger(shard.count) ||
    shard.count < 2 ||
    shard.count > MAX_SHARDS ||
    shard.index < 1 ||
    shard.index > shard.count
  ) {
    throw new VerificationFailure(
      'invalid-arguments',
      `shard must be <index>/<count> with 2 <= count <= ${MAX_SHARDS} and 1 <= index <= count`,
    );
  }
  return { index: shard.index, count: shard.count };
}

/**
 * Unsharded runs execute all seven phases with the complete suite.
 * Sharded shard 1 executes all seven phases with `--shard=1/<count>`; complementary
 * shards 2..N execute inventory plus their Vitest shard against an owned cluster.
 */
export function verificationPhases(shard?: VerificationShard): readonly VerificationPhase[] {
  if (shard === undefined) return DATABASE_VERIFICATION_PHASES;
  const validated = validateVerificationShard(shard);
  const shardArg = `--shard=${validated.index}/${validated.count}`;
  const withShard = (phase: VerificationPhase): VerificationPhase =>
    phase.name === 'tests'
      ? {
          ...phase,
          args: [
            ...phase.args,
            shardArg,
            '--reporter=default',
            '--reporter=./test/support/owned-timing-reporter.ts',
          ],
        }
      : phase;
  if (validated.index === 1) return DATABASE_VERIFICATION_PHASES.map(withShard);
  return DATABASE_VERIFICATION_PHASES.filter(
    (phase) => phase.name === 'inventory' || phase.name === 'tests',
  ).map(withShard);
}

/** The narrow view of an owned cluster that the launcher needs. */
export interface OwnedCluster {
  readonly connection: { user: string; password: string; host: string; port: number };
  readonly processes: { supervisorPid: number; watchdogPid: number; serverPid: number };
  close(): Promise<void>;
}

export interface VerificationOptions {
  readonly cwd: string;
  readonly archiveParent: string;
  readonly temporaryParent?: string;
  readonly keepRuns?: number;
  readonly signal?: AbortSignal;
  readonly phaseTimeoutMs?: number;
  readonly killGraceMs?: number;
  readonly cleanupWaitMs?: number;
  readonly shard?: VerificationShard;
}

/** Ports allow deterministic lifecycle tests; the CLI always uses the defaults. */
export interface VerificationPorts {
  readonly start?: (temporaryDirectory: string) => Promise<OwnedCluster>;
  readonly phases?: readonly VerificationPhase[];
  readonly capacity?: typeof temporaryCapacity;
}

export async function startOwnedCluster(temporaryDirectory: string): Promise<OwnedCluster> {
  const cluster = await startDisposablePostgres({ temporaryDirectory });
  const options = cluster.admin.options;
  return {
    connection: {
      user: String(options.user),
      password: String(options.password),
      host: String(options.host),
      port: Number(options.port ?? 5432),
    },
    processes: {
      supervisorPid: cluster.supervisorPid,
      watchdogPid: cluster.watchdogPid,
      serverPid: cluster.serverPid,
    },
    close: () => cluster.close(),
  };
}

export function connectionUrl(connection: OwnedCluster['connection']): string {
  const url = new URL('postgres://localhost/postgres');
  url.username = encodeURIComponent(connection.user);
  url.password = encodeURIComponent(connection.password);
  url.searchParams.set('host', connection.host);
  url.searchParams.set('port', String(connection.port));
  return url.href;
}

function cleanLogText(line: string): string {
  const escape = String.fromCharCode(27);
  const withoutEscapes = line.replace(new RegExp(`${escape}\\[[0-?]*[ -/]*[@-~]`, 'g'), '');
  return [...withoutEscapes]
    .filter((character) => {
      const code = character.charCodeAt(0);
      return (code >= 32 && code !== 127) || code === 9;
    })
    .join('');
}

export function redactLine(line: string, secrets: readonly string[]): string {
  let clean = cleanLogText(line);
  for (const secret of secrets
    .map(cleanLogText)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length))
    clean = clean.split(secret).join('[redacted]');
  clean = clean.replace(/postgres(?:ql)?:\/\/[^\s"'<>]+/gi, '[database URL redacted]');
  return Buffer.byteLength(clean) > LINE_BYTES
    ? `${Buffer.from(clean).subarray(0, LINE_BYTES).toString('utf8')} [line truncated]`
    : clean;
}

export {
  classifyStorageFailure as storageFailure,
  type StorageFailure,
} from './disposable-postgres-diagnostics.mjs';

/** An unterminated line longer than this is dropped whole: redaction needs the complete line. */
export const PARTIAL_LINE_BYTES = LINE_BYTES * 4;
/** Characters of a dropped line kept only to detect a storage error spanning chunks. */
const STORAGE_SCAN_CHARS = 64;
/** Inherited values shorter than this are not treated as secrets ('1', 'true', ports). */
export const MIN_SECRET_LENGTH = 8;

const STORAGE_SEVERITY: Record<StorageFailure, number> = {
  'filesystem-space-exhausted': 1,
  'user-quota-exhausted': 2,
};

function lineStream() {
  return { decoder: new StringDecoder('utf8'), partial: '', discarding: false, scan: '' };
}

/**
 * Bounded, line-redacted log. Secrets are removed from each complete line before
 * anything is retained, so truncation can never keep a partial credential. A line
 * too long to buffer is dropped whole, never split, and the storage diagnosis keeps
 * the most specific failure seen on any line.
 */
export class BoundedLog {
  private readonly streams = { stdout: lineStream(), stderr: lineStream() };
  private head: string[] = [];
  private headBytes = 0;
  private tail: string[] = [];
  private tailBytes = 0;
  private omitted = 0;
  totalBytes = 0;
  storage: StorageFailure | undefined;
  matchedStdout = false;
  constructor(
    private readonly secrets: readonly string[],
    private readonly expectedStdout?: RegExp,
  ) {}
  write(chunk: Buffer, source: 'stdout' | 'stderr' = 'stdout'): void {
    this.totalBytes += chunk.length;
    const stream = this.streams[source];
    this.consume(stream, stream.decoder.write(chunk), source === 'stdout');
  }
  private consume(stream: ReturnType<typeof lineStream>, decoded: string, stdout: boolean): void {
    let text = decoded;
    if (stream.discarding) {
      const end = text.indexOf('\n');
      this.noteStorage(stream.scan + (end === -1 ? text : text.slice(0, end)));
      if (end === -1) {
        stream.scan = (stream.scan + text).slice(-STORAGE_SCAN_CHARS);
        return;
      }
      stream.discarding = false;
      stream.scan = '';
      text = text.slice(end + 1);
    }
    const lines = (stream.partial + text).split('\n');
    stream.partial = lines.pop() ?? '';
    for (const line of lines) this.add(line, stdout);
    if (Buffer.byteLength(stream.partial) > PARTIAL_LINE_BYTES) {
      // Any prefix could end inside a credential, so none of this line is retained.
      this.noteStorage(stream.partial);
      this.retain('[overlong line dropped]\n');
      stream.scan = stream.partial.slice(-STORAGE_SCAN_CHARS);
      stream.partial = '';
      stream.discarding = true;
    }
  }
  private noteStorage(text: string): void {
    const found = classifyStorageFailure(text);
    if (found && (!this.storage || STORAGE_SEVERITY[found] > STORAGE_SEVERITY[this.storage]))
      this.storage = found;
  }
  private add(raw: string, stdout: boolean): void {
    this.noteStorage(raw);
    if (Buffer.byteLength(raw) > PARTIAL_LINE_BYTES) {
      this.retain('[overlong line dropped]\n');
      return;
    }
    if (stdout && this.expectedStdout && !this.matchedStdout) {
      this.expectedStdout.lastIndex = 0;
      this.matchedStdout = this.expectedStdout.test(raw);
    }
    this.retain(redactLine(raw, this.secrets) + '\n');
  }
  private retain(line: string): void {
    const size = Buffer.byteLength(line);
    if (this.headBytes + size <= HEAD_BYTES && this.tail.length === 0) {
      this.head.push(line);
      this.headBytes += size;
      return;
    }
    this.tail.push(line);
    this.tailBytes += size;
    while (this.tailBytes > TAIL_BYTES && this.tail.length > 0) {
      this.tailBytes -= Buffer.byteLength(this.tail.shift() ?? '');
      this.omitted++;
    }
  }
  text(): string {
    for (const [source, stream] of Object.entries(this.streams)) {
      const stdout = source === 'stdout';
      const rest = stream.decoder.end();
      if (rest) this.consume(stream, rest, stdout);
      if (stream.partial && !stream.discarding) this.add(stream.partial, stdout);
      stream.partial = '';
    }
    const gap = this.omitted ? [`[${this.omitted} line(s) omitted]\n`] : [];
    return [...this.head, ...gap, ...this.tail].join('');
  }
}

/** Values of credential-named inherited variables, ignoring values too short to be secrets. */
export function inheritedSecrets(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([key]) => /SECRET|TOKEN|PASSWORD|CREDENTIAL|(?:^|_)KEY(?:_|$)|DATABASE_URL/i.test(key))
    .map(([, value]) => value ?? '')
    .filter((value) => value.length >= MIN_SECRET_LENGTH)
    .flatMap((value) => value.split(/\r\n|[\r\n]/).filter(Boolean));
}

export interface TemporaryCapacity {
  filesystemAvailableBytes: number;
  filesystemAvailableInodes: number;
  /** Node cannot read quotactl; this states whether the mount enforces one. */
  userQuota: 'enforced-not-measured' | 'not-enabled' | 'unknown';
}

export function quotaFromMountinfo(
  mountinfo: string,
  path: string,
): TemporaryCapacity['userQuota'] {
  let best: { point: string; options: string } | undefined;
  for (const line of mountinfo.split('\n')) {
    const [left, right] = line.split(' - ');
    const fields = left?.split(' ') ?? [];
    const point = fields[4]?.replace(/\\040/g, ' ');
    if (!point || right === undefined) continue;
    const inside = point === '/' || path === point || path.startsWith(`${point}/`);
    if (inside && (!best || point.length >= best.point.length))
      best = { point, options: `${fields[5] ?? ''},${right.split(' ')[2] ?? ''}` };
  }
  if (!best) return 'unknown';
  if (/(?:^|,)(?:usr)?quota(?:,|$)|(?:^|,)usrjquota=/.test(best.options))
    return 'enforced-not-measured';
  if (/(?:^|,)(?:grp|prj)(?:quota(?:,|$)|jquota=)/.test(best.options)) return 'unknown';
  return 'not-enabled';
}

export async function temporaryCapacity(parent: string): Promise<TemporaryCapacity> {
  const stats = await statfs(parent);
  let userQuota: TemporaryCapacity['userQuota'] = 'unknown';
  try {
    userQuota = quotaFromMountinfo(await readFile('/proc/self/mountinfo', 'utf8'), parent);
  } catch {
    // Without mountinfo the quota state is unknown, never assumed absent.
  }
  return {
    filesystemAvailableBytes: stats.bavail * stats.bsize,
    filesystemAvailableInodes: stats.ffree,
    userQuota,
  };
}

const VERIFY_SEGMENT = 'ctrverify-XXXXXX';
/** Prefix of the parent directory the gate's own launcher tests create under TMPDIR. */
export const LAUNCHER_TEST_PREFIX = 'ctrvt-';
/**
 * Directories between the temporary root and the deepest cluster root of the fixed gate:
 * the launcher's own root, then (inside the full suite) a launcher test's ctrvt-* parent and
 * the nested launcher root it creates. mkdtemp adds six characters to each prefix.
 */
export const GATE_SOCKET_NESTING: readonly string[] = [
  VERIFY_SEGMENT,
  `${LAUNCHER_TEST_PREFIX}XXXXXX`,
  VERIFY_SEGMENT,
];
/** Nesting for caller-supplied phases, which start only the launcher's own cluster. */
export const PHASE_SOCKET_NESTING: readonly string[] = [VERIFY_SEGMENT];

/** The longest socket path a cluster can get below `parent` with the given nesting. */
export function deepestSocketPath(parent: string, nesting: readonly string[]): string {
  return join(parent, ...nesting, 'ctrpg-XXXXXX', 'socket', '.s.PGSQL.5432');
}

/** Reject parents whose deepest owned socket would exceed SOCKET_PATH_LIMIT. */
export function assertTemporarySocketRoot(
  parent: string,
  nesting: readonly string[] = GATE_SOCKET_NESTING,
): void {
  const socket = deepestSocketPath(parent, nesting);
  if (Buffer.byteLength(socket) > SOCKET_PATH_LIMIT)
    throw new VerificationFailure(
      'temporary-root-too-long',
      `temporary root ${parent} is too long for PostgreSQL Unix sockets; choose one of at most ${SOCKET_PATH_LIMIT - (Buffer.byteLength(socket) - Buffer.byteLength(parent))} bytes`,
    );
}

export class VerificationFailure extends Error {
  constructor(
    readonly category: string,
    message = `database verification failed (${category})`,
  ) {
    super(message);
  }
}

interface PhaseResult {
  name: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  passed: boolean;
  durationMs: number;
  stopReason?: 'cancelled' | 'timeout';
  failureCategory?: string;
  outputBytes: number;
  storage?: StorageFailure;
}

async function runPhase(
  phase: VerificationPhase,
  options: VerificationOptions,
  env: NodeJS.ProcessEnv,
  secrets: readonly string[],
): Promise<{ result: PhaseResult; output: string }> {
  const startedAt = performance.now();
  const log = new BoundedLog(secrets, phase.expectedOutput);
  let stopReason: PhaseResult['stopReason'];
  let spawnFailed = false;
  // The guard checks for reparenting before setpriv could arm the parent-death signal.
  const child = spawn(
    'setpriv',
    ['--pdeathsig', 'KILL', process.execPath, '--import', phaseOwnerGuard, ...phase.args],
    {
      cwd: options.cwd,
      env: { ...env, CTR_DB_VERIFY_OWNER_PID: String(process.pid) },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout.on('data', (chunk: Buffer) => log.write(chunk));
  child.stderr.on('data', (chunk: Buffer) => log.write(chunk, 'stderr'));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
    child.once('exit', (code, signal) => done({ code, signal }));
    child.once('error', () => {
      spawnFailed = true;
      if (child.pid === undefined) done({ code: null, signal: null });
    });
  });
  let escalation: ReturnType<typeof setTimeout> | undefined;
  const stop = (reason: 'cancelled' | 'timeout') => {
    if (stopReason || child.exitCode !== null || child.signalCode !== null) return;
    stopReason = reason;
    child.kill('SIGTERM');
    escalation = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, options.killGraceMs ?? 10_000);
  };
  const onAbort = () => stop('cancelled');
  options.signal?.addEventListener('abort', onAbort, { once: true });
  if (options.signal?.aborted) stop('cancelled');
  const timeout = setTimeout(() => stop('timeout'), options.phaseTimeoutMs ?? PHASE_TIMEOUT_MS);
  const result = await exited;
  clearTimeout(timeout);
  if (escalation) clearTimeout(escalation);
  options.signal?.removeEventListener('abort', onAbort);
  // A descendant can keep inherited pipes open; bound the wait, then stop reading.
  await Promise.race([
    Promise.all([
      new Promise((done) =>
        child.stdout.readableEnded ? done(0) : child.stdout.once('close', done),
      ),
      new Promise((done) =>
        child.stderr.readableEnded ? done(0) : child.stderr.once('close', done),
      ),
    ]),
    new Promise((done) => setTimeout(done, 5_000).unref()),
  ]);
  child.stdout.destroy();
  child.stderr.destroy();
  const output = log.text();
  const missingOutput = phase.expectedOutput !== undefined && !log.matchedStdout;
  const passed = !spawnFailed && !stopReason && result.code === 0 && !missingOutput;
  const failureCategory = passed
    ? undefined
    : (stopReason ??
      (spawnFailed
        ? 'phase-launch-failed'
        : (log.storage ??
          (missingOutput && result.code === 0 ? 'expected-output-missing' : 'phase-failed'))));
  const phaseResult: PhaseResult = {
    name: phase.name,
    ...result,
    passed,
    durationMs: Math.round(performance.now() - startedAt),
    ...(stopReason ? { stopReason } : {}),
    ...(failureCategory ? { failureCategory } : {}),
    outputBytes: log.totalBytes,
    ...(log.storage ? { storage: log.storage } : {}),
  };
  return { result: phaseResult, output };
}

function writeJson(path: string, value: unknown): Promise<void> {
  return writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}

async function writeResult(archive: string, value: unknown): Promise<void> {
  const pending = join(archive, '.result.pending');
  try {
    await writeFile(pending, JSON.stringify(value, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    await rename(pending, join(archive, 'result.json'));
  } catch (error) {
    await rm(pending, { force: true }).catch(() => undefined);
    throw error;
  }
}

function observedStartupCleanup(error: unknown) {
  if (
    !(error instanceof Error) ||
    !('cleanup' in error) ||
    typeof error.cleanup !== 'object' ||
    !error.cleanup
  )
    return undefined;
  if (!('evidence' in error.cleanup) || !(error.cleanup.evidence instanceof ProcessEvidence))
    return undefined;
  const { exit, stderrEnd, stderrClose, ipc } = error.cleanup.evidence.observed;
  return { supervisorExit: exit, stderrClosed: stderrEnd && stderrClose, ipcClosed: ipc };
}

/** Remove only finalized run directories, oldest first. Incomplete runs require manual review. */
export async function pruneArchive(
  parent: string,
  keep: number,
  currentRun?: string,
): Promise<string[]> {
  const uid = process.getuid?.();
  const directory = await lstat(parent);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) !== 0)
    throw new VerificationFailure('archive-directory-not-private');
  const runs: { name: string; finalizedAt: number }[] = [];
  for (const entry of await readdir(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^run-[0-9TZ-]+-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
    try {
      const run = join(parent, entry.name);
      const dir = await lstat(run);
      if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o077) !== 0) continue;
      const marker = await lstat(join(run, FINALIZED_MARKER));
      const summary = await lstat(join(run, 'result.json'));
      if (
        marker.isFile() &&
        marker.uid === uid &&
        (marker.mode & 0o077) === 0 &&
        summary.isFile() &&
        summary.uid === uid &&
        (summary.mode & 0o077) === 0
      )
        runs.push({ name: entry.name, finalizedAt: summary.mtimeMs });
    } catch (error) {
      // Another run may be pruning this archive, or the archive may not be finalized.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  runs.sort((a, b) => a.finalizedAt - b.finalizedAt || a.name.localeCompare(b.name));
  const excess = Math.max(0, runs.length - keep);
  // Concurrent invocations must only delete in one direction, including when mtimes tie.
  const olderRuns =
    currentRun === undefined ? excess : runs.findIndex(({ name }) => name === currentRun);
  const removed = runs.slice(0, Math.max(0, Math.min(excess, olderRuns))).map(({ name }) => name);
  for (const name of removed) await rm(join(parent, name), { recursive: true, force: true });
  return removed;
}

/**
 * Every ctrpg-* entry anywhere inside the owned directory, at any depth and under any
 * directory name (the gate nests one under a ctrvt- parent and a ctrverify- root). A cluster root is
 * reported, not entered. Symlinks are not followed. A directory that cannot be read may hold
 * a cluster root, so it is reported too and the owned directory is retained.
 */
export async function clusterRoots(temporary: string): Promise<string[]> {
  const found: string[] = [];
  const visit = async (directory: string, relative: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (!relative) throw error;
      // A nested directory removed by its own owner mid-walk holds nothing to report.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') found.push(relative);
      return;
    }
    for (const entry of entries) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.name.startsWith('ctrpg-')) found.push(path);
      else if (entry.isDirectory()) await visit(join(directory, entry.name), path);
    }
  };
  await visit(temporary, '');
  return found.sort();
}

export async function runDatabaseVerification(
  options: VerificationOptions,
  ports: VerificationPorts = {},
): Promise<string> {
  const shard = options.shard === undefined ? undefined : validateVerificationShard(options.shard);
  const phases = ports.phases ?? verificationPhases(shard);
  const keepRuns = options.keepRuns ?? DEFAULT_KEEP_RUNS;
  if (!Number.isInteger(keepRuns) || keepRuns < 1 || keepRuns > 1000)
    throw new VerificationFailure(
      'invalid-arguments',
      'keep-runs must be an integer from 1 to 1000',
    );
  const temporaryInput = options.temporaryParent ?? tmpdir();
  if (!isAbsolute(options.archiveParent) || !isAbsolute(temporaryInput))
    throw new VerificationFailure('invalid-arguments', 'verification directories must be absolute');
  const parent = await realpath(temporaryInput);
  // The fixed gate's own launcher tests nest ctrvt-*/ctrverify-* below the launcher's TMPDIR.
  assertTemporarySocketRoot(
    parent,
    ports.phases === undefined ? GATE_SOCKET_NESTING : PHASE_SOCKET_NESTING,
  );
  await mkdir(options.archiveParent, { recursive: true, mode: 0o700 });
  const archiveParent = await realpath(options.archiveParent);
  const parentStats = await lstat(archiveParent);
  if (parentStats.uid !== process.getuid?.() || (parentStats.mode & 0o077) !== 0)
    throw new VerificationFailure('archive-directory-not-private');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const archive = await mkdtemp(join(archiveParent, `run-${stamp}-`));
  const phaseResults: PhaseResult[] = [];
  const phaseEvidenceFailures: { name: string; artifact: string }[] = [];
  let failure: VerificationFailure | undefined;
  let temporary: string | undefined;
  let retainedTemporary: string | undefined;
  let cleanupFailureCategory: string | undefined;
  let startupCleanup: ReturnType<typeof observedStartupCleanup>;
  let resultWriteFailed = false;
  const runStartedAt = performance.now();
  let capacityCheckMs: number | undefined;
  let clusterStartMs: number | undefined;
  let clusterCloseMs: number | undefined;
  let disposalWaitMs: number | undefined;
  let cluster: OwnedCluster | undefined;
  try {
    const capacityStart = performance.now();
    const capacity = await (ports.capacity ?? temporaryCapacity)(parent);
    capacityCheckMs = Math.round(performance.now() - capacityStart);
    await writeJson(join(archive, 'capacity.json'), { parent, ...capacity });
    if (capacity.filesystemAvailableBytes < MIN_FREE_BYTES)
      throw new VerificationFailure('filesystem-space-insufficient');
    if (capacity.filesystemAvailableInodes < MIN_FREE_INODES)
      throw new VerificationFailure('filesystem-inodes-insufficient');
    temporary = await mkdtemp(join(parent, 'ctrverify-'));
    if (options.signal?.aborted) throw new VerificationFailure('cancelled');
    // Startup is bounded by the fixture's own deadlines; cancellation then closes it.
    const clusterStart = performance.now();
    cluster = await (ports.start ?? startOwnedCluster)(temporary);
    clusterStartMs = Math.round(performance.now() - clusterStart);
    const url = connectionUrl(cluster.connection);
    await writeJson(join(archive, 'owned.json'), {
      temporary,
      socketDirectory: cluster.connection.host,
      ...cluster.processes,
    });
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('PG')) delete env[key];
    Object.assign(env, {
      TMPDIR: temporary,
      DATABASE_URL: url,
      DB_TESTS_REQUIRED: '1',
      CTR_FIXTURE_TESTS: '1',
    });
    const secrets = [url, cluster.connection.password, ...inheritedSecrets(process.env)];
    for (const phase of phases) {
      if (options.signal?.aborted) throw new VerificationFailure('cancelled');
      const { result, output } = await runPhase(phase, options, env, secrets);
      phaseResults.push(result);
      const writes = await Promise.allSettled([
        writeFile(join(archive, `${phase.name}.log`), output, { mode: 0o600 }),
        writeJson(join(archive, `${phase.name}.json`), result),
      ]);
      for (const [index, artifact] of ['log', 'json'].entries()) {
        if (writes[index]?.status === 'rejected')
          phaseEvidenceFailures.push({ name: phase.name, artifact });
      }
      if (!result.passed) throw new VerificationFailure(result.failureCategory ?? 'phase-failed');
      if (phaseEvidenceFailures.length) throw new VerificationFailure('phase-evidence-failed');
    }
  } catch (error) {
    const storage = storageDiagnosis(error);
    if (!cluster) {
      startupCleanup = observedStartupCleanup(error);
      if (startupCleanup && Object.values(startupCleanup).some((complete) => !complete))
        cleanupFailureCategory = 'startup-cleanup-unconfirmed';
    }
    failure =
      error instanceof VerificationFailure
        ? error
        : new VerificationFailure(
            storage ?? (cluster ? 'phase-evidence-failed' : 'startup-failed'),
          );
  } finally {
    if (cluster) {
      const closeStart = performance.now();
      try {
        await cluster.close();
      } catch {
        cleanupFailureCategory = 'cluster-cleanup-failed';
      } finally {
        clusterCloseMs = Math.round(performance.now() - closeStart);
      }
    }
    if (temporary) {
      retainedTemporary = temporary;
      const disposalStart = performance.now();
      try {
        // The watchdogs own cluster data. Wait for their disposal; never delete a ctrpg root.
        const deadline = Date.now() + (options.cleanupWaitMs ?? 15_000);
        let remaining = await clusterRoots(temporary);
        while (remaining.length > 0 && Date.now() < deadline) {
          await new Promise((done) => setTimeout(done, 100));
          remaining = await clusterRoots(temporary);
        }
        if (remaining.length > 0) cleanupFailureCategory ??= 'cluster-data-not-disposed';
        else if (!cleanupFailureCategory) {
          await rm(temporary, { recursive: true, force: true });
          retainedTemporary = undefined;
        }
      } catch {
        cleanupFailureCategory ??= 'temporary-cleanup-failed';
      } finally {
        disposalWaitMs = Math.round(performance.now() - disposalStart);
      }
    }
    if (options.signal?.aborted) failure ??= new VerificationFailure('cancelled');
    if (cleanupFailureCategory) failure ??= new VerificationFailure(cleanupFailureCategory);
    let archiveFinalizationFailed = false;
    const evidence = () => ({
      passed: failure === undefined,
      ...(shard ? { shard } : {}),
      failureCategory: failure?.category,
      cleanupFailureCategory,
      startupCleanup,
      ...(archiveFinalizationFailed ? { archiveFinalizationFailed } : {}),
      phases: phaseResults.map(({ name, passed, failureCategory, durationMs }) => ({
        name,
        passed,
        failureCategory,
        durationMs,
      })),
      timings: {
        ...(capacityCheckMs !== undefined ? { capacityCheckMs } : {}),
        ...(clusterStartMs !== undefined ? { clusterStartMs } : {}),
        ...(clusterCloseMs !== undefined ? { clusterCloseMs } : {}),
        ...(disposalWaitMs !== undefined ? { disposalWaitMs } : {}),
        totalMs: Math.round(performance.now() - runStartedAt),
      },
      ...(phaseEvidenceFailures.length ? { phaseEvidenceFailures } : {}),
      dataRetention: retainedTemporary ? 'cluster disposal not confirmed' : 'owned data removed',
      ...(retainedTemporary ? { retainedTemporary } : {}),
      completed: new Date().toISOString(),
    });
    if (!retainedTemporary) {
      try {
        await writeFile(join(archive, FINALIZED_MARKER), '', { mode: 0o600, flag: 'wx' });
      } catch {
        archiveFinalizationFailed = true;
        failure ??= new VerificationFailure('archive-finalization-failed');
      }
    }
    try {
      // Honor cancellation through cleanup and marker creation, then commit one outcome.
      // A marker without an atomic result is incomplete.
      if (options.signal?.aborted) failure ??= new VerificationFailure('cancelled');
      await writeResult(archive, evidence());
    } catch {
      resultWriteFailed = true;
      failure ??= new VerificationFailure('archive-write-failed');
    }
    if (!retainedTemporary && !archiveFinalizationFailed && !resultWriteFailed) {
      try {
        await pruneArchive(archiveParent, keepRuns, basename(archive));
      } catch {
        process.stderr.write('Warning: owned database verification archive retention failed.\n');
      }
    }
  }
  if (failure)
    throw new VerificationFailure(
      failure.category,
      `${failure.message}; bounded evidence${resultWriteFailed || phaseEvidenceFailures.length ? ' incomplete' : ''}: ${archive}`,
    );
  return archive;
}

const USAGE =
  'usage: verify:owned [--temp-root <absolute dir>] [--archive-dir <absolute dir>] [--keep-runs <n>] [--phase-timeout-minutes <1-240>] [--shard <index>/<count>]';
const OPTIONS = [
  '--temp-root',
  '--archive-dir',
  '--keep-runs',
  '--phase-timeout-minutes',
  '--shard',
];

function parseShardArgument(value: string): VerificationShard {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(value);
  if (!match) throw new VerificationFailure('invalid-arguments', USAGE);
  try {
    return validateVerificationShard({ index: Number(match[1]), count: Number(match[2]) });
  } catch {
    throw new VerificationFailure('invalid-arguments', USAGE);
  }
}

export function parseVerificationArguments(
  args: readonly string[],
  cwd: string,
): VerificationOptions {
  let temporaryParent = process.env['CTR_DB_VERIFY_TMPDIR'] || undefined;
  let archiveParent = resolve(cwd, '../../.artifacts/db-verification');
  let keepRuns: number | undefined;
  let phaseTimeoutMs: number | undefined;
  let shard: VerificationShard | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i] ?? '';
    const value = args[i + 1];
    if (!OPTIONS.includes(key) || !value || seen.has(key))
      throw new VerificationFailure('invalid-arguments', USAGE);
    seen.add(key);
    if (key === '--temp-root') temporaryParent = value;
    else if (key === '--archive-dir') archiveParent = value;
    else if (key === '--shard') shard = parseShardArgument(value);
    else {
      if (!/^[0-9]+$/.test(value)) throw new VerificationFailure('invalid-arguments', USAGE);
      if (key === '--keep-runs') keepRuns = Number(value);
      else {
        const minutes = Number(value);
        if (minutes < 1 || minutes > 240) throw new VerificationFailure('invalid-arguments', USAGE);
        phaseTimeoutMs = minutes * 60_000;
      }
    }
  }
  return {
    cwd,
    archiveParent,
    ...(temporaryParent === undefined ? {} : { temporaryParent }),
    ...(keepRuns === undefined ? {} : { keepRuns }),
    ...(phaseTimeoutMs === undefined ? {} : { phaseTimeoutMs }),
    ...(shard === undefined ? {} : { shard }),
  };
}
