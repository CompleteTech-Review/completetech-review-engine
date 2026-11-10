import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';

/**
 * Lifecycle control for the web startup tests.
 *
 * Every process this module launches carries an owner token in its environment, and children
 * inherit it. On Linux a process counts as owned only when its token was minted by this module
 * instance and it runs as the same user. Before each signal the pid is re-read and must still have
 * the same user, start time, token and group as when it was scanned.
 *
 * Neither the working directory nor an open file proves ownership. A process under a fixture path
 * without a matching token is reported and left untouched. Messages carry only pid, state and
 * process name. Command lines and environment values are never read into messages.
 *
 * Off Linux there is no /proc. Ownership then falls back to the process group a launch created,
 * and a group is signalled only while its leader is still alive. Members of a group whose leader
 * has exited cannot be verified, so they are never signalled and the fallback cannot wait for them.
 *
 * This module bounds and attributes the teardown of the suite's own processes. It does not establish
 * the cause of the CI `ENOTEMPTY` (issue #1049), which remains unproven.
 */

/** Environment variable carrying the owner token. */
export const OWNER_ENV = 'CTR_WEB_TEST_OWNER';

export const DEFAULT_GRACE_MS = 5_000;
export const DEFAULT_KILL_MS = 5_000;
const EXIT_OBSERVE_MS = 1_000;
const POLL_MS = 25;
/** Consecutive clean scans required before the table counts as quiet. */
const QUIET_SCANS = 2;

/** Worst case for one launch: the grace wait, the final wait and the leader-exit observation. */
export function worstCaseStopMs(grace = DEFAULT_GRACE_MS, kill = DEFAULT_KILL_MS): number {
  return grace + kill + EXIT_OBSERVE_MS;
}

/**
 * Hook budgets for the startup suite. The per-test hook covers stopping every launch of one test,
 * which runs concurrently, so it needs at least twice one launch's worst case. The suite hook covers
 * one sweep plus both fixture removals.
 */
export const TEARDOWN_HOOK_TIMEOUT_MS = 60_000;
export const SUITE_TEARDOWN_TIMEOUT_MS = 120_000;

const RUN_ID = randomUUID();
let launchCount = 0;
const active = new Map<string, OwnedLaunch>();
const HAS_PROC = process.platform === 'linux' && existsSync('/proc/self/environ');

export interface LaunchHandle {
  readonly child: {
    readonly pid?: number | undefined;
    readonly exitCode: number | null;
    readonly signalCode: NodeJS.Signals | null;
  };
  readonly token: string;
}

export interface OwnedLaunch extends LaunchHandle {
  readonly child: ChildProcess;
  readonly exit: Promise<number | null>;
  output(): string;
}

/** A process as seen by a scan. Identity is pid + start time + token + user + group. */
export interface OwnedRecord {
  readonly pid: number;
  readonly uid: number;
  readonly startTime: string;
  readonly token: string;
  readonly group: number;
}

/** One pass over the process table. */
export interface Survey {
  readonly records: OwnedRecord[];
  readonly unknown: number;
}

/** A process's identity re-read immediately before a signal. */
export interface Identity {
  readonly uid: number;
  readonly startTime: string;
  readonly token: string | undefined;
  readonly group: number;
}

/**
 * The process table the lifecycle code reads and signals through. The default adapters read /proc
 * (Linux) or ps and process groups (elsewhere). Tests substitute a mocked table, so identity checks
 * can be exercised without touching the host.
 */
export interface ProcIo {
  /**
   * Live processes of this user that carry a token matching `match`, plus the count of same-user
   * processes that could not be read at this moment. An unreadable process is not known to be gone.
   */
  survey(match: (token: string) => boolean, leaders: readonly number[]): Survey;
  /** The current identity of `pid`, or undefined when it cannot be read. */
  identity(pid: number): Identity | undefined;
  /** Sends one signal on behalf of `record`. Only called after `identity` has matched. */
  deliver(record: OwnedRecord, signal: NodeJS.Signals): void;
  /** Every live pid, for diagnostics only. */
  list(): number[];
  /** State and process name, for diagnostics only. */
  describe(pid: number): { readonly state: string; readonly comm: string } | undefined;
  /** Absolute cwd and open-file paths, for diagnostics only. */
  paths(pid: number): string[];
  /** The owner token, for diagnostics only. Its value is compared, never printed. */
  tokenOf(pid: number): string | undefined;
}

export interface StopOptions {
  /** Bounded wait after SIGTERM before escalating. */
  readonly graceMs?: number;
  /** Bounded wait after SIGKILL before reporting survivors. */
  readonly killMs?: number;
  /** The process table to use. Defaults to the host. */
  readonly io?: ProcIo;
}

/** Spawns a process as its own group leader, carrying a fresh owner token. */
export function launchOwned(
  argv: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): OwnedLaunch {
  const [command = '', ...args] = argv;
  launchCount += 1;
  const token = `${RUN_ID}:${launchCount}`;
  // detached: the leader leads its own group, so the fallback can attribute members to this launch.
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: { ...options.env, [OWNER_ENV]: token },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let captured = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    captured += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    captured += chunk.toString('utf8');
  });
  const exit = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => resolve(code));
    // A spawn that fails (for example a missing binary) emits 'error' and no 'exit'.
    child.once('error', (error) => {
      captured += `spawn failed: ${error.message}`;
      resolve(null);
    });
  });
  const launch: OwnedLaunch = { child, exit, token, output: () => captured };
  active.set(token, launch);
  return launch;
}

/**
 * Stops every owned process of one launch: SIGTERM, a bounded wait for the whole owned set to be
 * gone (the leader may already have exited), SIGKILL, and a bounded final wait. Throws with the
 * survivors if any remain.
 */
export async function stopOwned(launch: OwnedLaunch, options: StopOptions = {}): Promise<void> {
  const io = options.io ?? defaultIo();
  await terminate(io, (token) => token === launch.token, {
    ...options,
    leaders: launch.child.pid === undefined ? [] : [launch.child.pid],
  });
  const observed = await Promise.race([
    launch.exit.then(() => true),
    sleep(EXIT_OBSERVE_MS).then(() => false),
  ]);
  if (!observed) {
    throw new Error(
      `leader ${launch.child.pid} exit was not observed within ${EXIT_OBSERVE_MS} ms`,
    );
  }
  active.delete(launch.token);
}

/**
 * Stops several launches at once, so the total time is one launch's worst case, not their sum.
 * Every launch is attempted. Returns the launches that stopped and the failure of each other one.
 */
export async function stopAllOwned(
  launches: readonly OwnedLaunch[],
  options: StopOptions = {},
): Promise<{ readonly stopped: OwnedLaunch[]; readonly errors: unknown[] }> {
  const settled = await Promise.allSettled(launches.map((launch) => stopOwned(launch, options)));
  const stopped: OwnedLaunch[] = [];
  const errors: unknown[] = [];
  settled.forEach((result, index) => {
    const launch = launches[index];
    if (result.status === 'fulfilled' && launch !== undefined) {
      stopped.push(launch);
    } else if (result.status === 'rejected') {
      errors.push(result.reason);
    }
  });
  return { stopped, errors };
}

/**
 * Stops every owned process of this module instance, then reports the unowned processes whose
 * working directory or open file lies under `fixtureRoots`. Unowned processes are reported only.
 */
export async function sweepOwned(
  options: { readonly io?: ProcIo; readonly fixtureRoots?: readonly string[] } = {},
): Promise<string[]> {
  const io = options.io ?? defaultIo();
  const leaders = [...active.values()]
    .filter((launch) => launch.token.startsWith(`${RUN_ID}:`) && launch.child.pid !== undefined)
    .map((launch) => launch.child.pid as number);
  await terminate(io, (token) => token.startsWith(`${RUN_ID}:`), { leaders });
  for (const token of [...active.keys()]) {
    if (token.startsWith(`${RUN_ID}:`)) {
      active.delete(token);
    }
  }
  return (options.fixtureRoots ?? []).flatMap((root) => diagnoseFixture(root, io));
}

/**
 * The end of a suite. A sweep that fails leaves every fixture in place, so the survivor error is
 * never mixed with a removal that might race a live writer. Otherwise each removal is attempted
 * independently, and every failure is kept. The environment check runs in all cases.
 */
export async function teardownSuite(steps: {
  readonly sweep: () => Promise<void>;
  readonly check: () => void;
  readonly removals: readonly (() => void)[];
}): Promise<void> {
  const errors: unknown[] = [];
  let swept = true;
  try {
    await steps.sweep();
  } catch (error) {
    swept = false;
    errors.push(error);
  }
  try {
    steps.check();
  } catch (error) {
    errors.push(error);
  }
  if (swept) {
    for (const remove of steps.removals) {
      try {
        remove();
      } catch (error) {
        errors.push(error);
      }
    }
  } else if (steps.removals.length > 0) {
    errors.push(new Error('fixtures kept for diagnosis: owned processes survived the sweep'));
  }
  throwAggregate(errors);
}

/** Throws the one error as it is, or every error together. Does nothing for none. */
export function throwAggregate(errors: readonly unknown[], message = 'several failures'): void {
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, message);
  }
}

/**
 * Removes one fixture directory after checking it is exactly a real directory, directly inside
 * `root`, with the expected name prefix. A symbolic link at any of these places is refused, and
 * `rmSync` never follows links, so a link into the checkout cannot pull its target away. Errors are
 * not caught here: a live writer must stay visible.
 */
export function removeOwnedFixture(target: string, root: string, prefix: string): void {
  const stat = lstatSync(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`refusing to remove ${path.basename(target)}: not a real directory`);
  }
  if (realpathSync(path.dirname(target)) !== realpathSync(root)) {
    throw new Error(
      `refusing to remove ${path.basename(target)}: not directly inside the expected root`,
    );
  }
  if (!path.basename(target).startsWith(prefix)) {
    throw new Error(`refusing to remove ${path.basename(target)}: unexpected name`);
  }
  rmSync(target, { recursive: true, force: true });
}

/**
 * `removeOwnedFixture` with a diagnosis attached on failure: the processes that still have a path
 * under the fixture are listed (pid, state, name only). They are never signalled from here.
 */
export function removeFixtureDiagnosed(
  target: string,
  root: string,
  prefix: string,
  io: ProcIo = defaultIo(),
): void {
  try {
    removeOwnedFixture(target, root, prefix);
  } catch (error) {
    const holders = existsSync(target) ? diagnoseFixture(target, io) : [];
    const detail =
      holders.length > 0 ? `\nprocesses with a path under the fixture:\n${holders.join('\n')}` : '';
    throw new Error(`fixture removal failed: ${(error as Error).message}${detail}`, {
      cause: error,
    });
  }
}

/** True only when `child` is strictly inside `parent`, compared by whole path components. */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..';
}

/** Like `isInside`, but `parent` itself also counts (used for diagnostics, never for removal). */
export function isWithin(child: string, parent: string): boolean {
  return path.resolve(child) === path.resolve(parent) || isInside(child, parent);
}

/** Unowned and owned processes under `dir` by cwd or open file, for messages only. */
export function diagnoseFixture(dir: string, io: ProcIo = defaultIo()): string[] {
  const root = realpathSync(dir);
  const lines: string[] = [];
  for (const pid of io.list()) {
    if (!io.paths(pid).some((p) => isWithin(p, root))) {
      continue;
    }
    const info = io.describe(pid);
    if (info === undefined) {
      continue;
    }
    const token = io.tokenOf(pid);
    const owned = token !== undefined && token.startsWith(`${RUN_ID}:`);
    lines.push(
      `pid ${pid} ${owned ? 'owned' : 'NOT owned, left untouched'} state ${info.state} ${info.comm}`,
    );
  }
  return lines;
}

/** The default process table: /proc on Linux, process groups elsewhere. */
export function defaultIo(): ProcIo {
  if (HAS_PROC) {
    return linuxIo();
  }
  return groupIo(() => [...active.values()]);
}

/** The Linux process table, read from /proc. Scans only same-user processes. */
export function linuxIo(): ProcIo {
  const myUid = process.getuid?.() ?? -1;
  return {
    survey(match, leaders) {
      const records: OwnedRecord[] = [];
      let unknown = 0;
      for (const pid of listPids()) {
        const verdict = classify(pid, myUid, match, leaders);
        if (verdict === 'unknown') {
          unknown += 1;
        } else if (verdict !== 'ignore') {
          records.push(verdict);
        }
      }
      return { records, unknown };
    },
    identity(pid) {
      const stat = readStat(pid);
      if (stat === undefined || stat.state === 'Z' || stat.state === 'X') {
        return undefined;
      }
      const uid = uidOf(pid);
      if (uid === undefined) {
        return undefined;
      }
      return { uid, startTime: stat.startTime, token: tokenOf(pid), group: stat.group };
    },
    deliver(record, signal) {
      signalOne(record.pid, signal);
    },
    list() {
      return listPids();
    },
    describe(pid) {
      const stat = readStat(pid);
      return stat === undefined ? undefined : { state: stat.state, comm: stat.comm };
    },
    paths(pid) {
      return linkPaths([cwdOf(pid) ?? '', ...openFilesOf(pid)]);
    },
    tokenOf,
  };
}

/** A group-based table for platforms without /proc. A group is signalled only while its leader lives. */
export function groupIo(
  getLeaders: () => readonly LaunchHandle[],
  readPs: () => string = psRows,
  killGroup: (group: number, signal: NodeJS.Signals) => void = (group, signal) => {
    process.kill(-group, signal);
  },
): ProcIo {
  const myUid = process.getuid?.() ?? -1;
  const leaderOf = (group: number): LaunchHandle | undefined =>
    getLeaders().find(
      (leader) =>
        leader.child.pid === group &&
        leader.child.exitCode === null &&
        leader.child.signalCode === null,
    );
  return {
    survey(match) {
      const records: OwnedRecord[] = [];
      for (const row of parsePs(readPs())) {
        if (row.state.startsWith('Z')) {
          continue;
        }
        const leader = leaderOf(row.pgid);
        if (leader !== undefined && match(leader.token)) {
          records.push({
            pid: row.pid,
            uid: myUid,
            startTime: '',
            token: leader.token,
            group: row.pgid,
          });
        }
      }
      // A ps snapshot has no unreadable entries, so nothing is counted as unknown.
      return { records, unknown: 0 };
    },
    identity(pid) {
      const row = parsePs(readPs()).find((candidate) => candidate.pid === pid);
      if (row === undefined) {
        return undefined;
      }
      const leader = leaderOf(row.pgid);
      if (leader === undefined) {
        return undefined;
      }
      return { uid: myUid, startTime: '', token: leader.token, group: row.pgid };
    },
    deliver(record, signal) {
      killGroup(record.group, signal);
    },
    list() {
      return parsePs(readPs()).map((row) => row.pid);
    },
    describe(pid) {
      const row = parsePs(readPs()).find((candidate) => candidate.pid === pid);
      return row === undefined ? undefined : { state: row.state, comm: row.comm };
    },
    paths() {
      return [];
    },
    tokenOf() {
      return undefined;
    },
  };
}

// --- internals --------------------------------------------------------------

/** The key a graceful signal is recorded under: a pid is only the same process with the same start time. */
function identityKey(record: OwnedRecord): string {
  return `${record.pid}:${record.startTime}:${record.group}`;
}

function sameIdentity(now: Identity | undefined, record: OwnedRecord): boolean {
  return (
    now !== undefined &&
    now.uid === record.uid &&
    now.startTime === record.startTime &&
    now.token === record.token &&
    now.group === record.group
  );
}

/** Re-reads the identity, and signals only when it still matches the scan. True when sent. */
function deliverChecked(io: ProcIo, record: OwnedRecord, signal: NodeJS.Signals): boolean {
  if (!sameIdentity(io.identity(record.pid), record)) {
    return false;
  }
  io.deliver(record, signal);
  return true;
}

/** Sends `signal` to each record whose identity has not already received it. */
function sendNew(
  io: ProcIo,
  records: readonly OwnedRecord[],
  signal: NodeJS.Signals,
  sent: Set<string>,
): void {
  for (const record of records) {
    const key = identityKey(record);
    if (!sent.has(key) && deliverChecked(io, record, signal)) {
      sent.add(key);
    }
  }
}

async function terminate(
  io: ProcIo,
  match: (token: string) => boolean,
  options: {
    readonly graceMs?: number;
    readonly killMs?: number;
    readonly leaders?: readonly number[];
  },
): Promise<void> {
  const leaders = options.leaders ?? [];
  const grace = options.graceMs ?? DEFAULT_GRACE_MS;
  const kill = options.killMs ?? DEFAULT_KILL_MS;
  const termed = new Set<string>();
  const killed = new Set<string>();
  sendNew(io, io.survey(match, leaders).records, 'SIGTERM', termed);
  let left = await waitForQuiet(io, match, grace, leaders, (records) =>
    sendNew(io, records, 'SIGTERM', termed),
  );
  if (left.records.length > 0) {
    // Every survivor, and any owned process that appears while escalating, receives SIGKILL.
    sendNew(io, left.records, 'SIGKILL', killed);
    left = await waitForQuiet(io, match, kill, leaders, (records) =>
      sendNew(io, records, 'SIGKILL', killed),
    );
  }
  if (left.records.length > 0 || left.unknown > 0) {
    throw new Error(survivorMessage(io, left));
  }
}

function survivorMessage(io: ProcIo, left: Survey): string {
  if (left.records.length > 0) {
    const named = left.records.map((record) => describeRecord(io, record)).join('; ');
    const unverified = left.unknown > 0 ? `; ${left.unknown} more could not be read` : '';
    return `owned processes still running after SIGKILL: ${named}${unverified}`;
  }
  return `owned processes could not be verified after SIGKILL: ${left.unknown} process(es) could not be read`;
}

/**
 * Polls until the table is quiet: no owned process and nothing unreadable, on `QUIET_SCANS` scans in
 * a row. Stops at the deadline, returning whatever is left. `onFound` sees every scan's records.
 */
async function waitForQuiet(
  io: ProcIo,
  match: (token: string) => boolean,
  ms: number,
  leaders: readonly number[],
  onFound: (records: readonly OwnedRecord[]) => void,
): Promise<Survey> {
  const deadline = Date.now() + ms;
  let quiet = 0;
  for (;;) {
    const survey = io.survey(match, leaders);
    onFound(survey.records);
    if (survey.records.length === 0 && survey.unknown === 0) {
      quiet += 1;
      if (quiet >= QUIET_SCANS) {
        return survey;
      }
    } else {
      quiet = 0;
    }
    if (Date.now() >= deadline) {
      return survey;
    }
    await sleep(POLL_MS);
  }
}

function describeRecord(io: ProcIo, record: OwnedRecord): string {
  const info = io.describe(record.pid);
  return info === undefined
    ? `pid ${record.pid} (exited)`
    : `pid ${record.pid} state ${info.state} ${info.comm}`;
}

function signalOne(target: number, signal: NodeJS.Signals): void {
  try {
    process.kill(target, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error;
    }
  }
}

function listPids(): number[] {
  const pids: number[] = [];
  for (const name of readdirSync('/proc')) {
    if (/^\d+$/.test(name) && Number(name) !== process.pid) {
      pids.push(Number(name));
    }
  }
  return pids;
}

type Verdict = OwnedRecord | 'ignore' | 'unknown';

/**
 * Classifies one pid. A process is `ignore` when it is gone, a zombie, another user's, or carries no
 * matching token. It is `unknown` when it is present but a read failed or came back empty, because
 * right after a signal or an exec the table can be briefly unreadable. Only a readable, same-user,
 * token-matching process is a record.
 */
function classify(
  pid: number,
  myUid: number,
  match: (token: string) => boolean,
  leaders: readonly number[],
): Verdict {
  const status = readText(`/proc/${pid}/status`);
  if (status.kind === 'gone') {
    return 'ignore';
  }
  if (status.kind === 'failed') {
    return unverifiable(pid, leaders);
  }
  const uid = parseUid(status.text);
  if (uid === undefined) {
    return unverifiable(pid, leaders);
  }
  if (uid !== myUid) {
    return 'ignore';
  }
  const stat = readText(`/proc/${pid}/stat`);
  if (stat.kind === 'gone') {
    return 'ignore';
  }
  if (stat.kind === 'failed') {
    return unverifiable(pid, leaders);
  }
  const parsed = parseStat(stat.text);
  if (parsed === undefined) {
    return unverifiable(pid, leaders);
  }
  if (parsed.state === 'Z' || parsed.state === 'X') {
    return 'ignore';
  }
  const environ = readText(`/proc/${pid}/environ`);
  if (environ.kind === 'gone') {
    return 'ignore';
  }
  if (environ.kind === 'failed' || environ.text === '') {
    return unverifiable(pid, leaders);
  }
  const token = tokenFromEnviron(environ.text);
  if (token === undefined || !match(token)) {
    return 'ignore';
  }
  return { pid, uid, startTime: parsed.startTime, token, group: parsed.group };
}

type Read =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' };

function readText(file: string): Read {
  try {
    return { kind: 'ok', text: readFileSync(file, 'utf8') };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ESRCH' ? { kind: 'gone' } : { kind: 'failed' };
  }
}

function parseUid(status: string): number | undefined {
  const match = /^Uid:\s+(\d+)/m.exec(status);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function parseStat(
  stat: string,
):
  | {
      readonly state: string;
      readonly ppid: number;
      readonly startTime: string;
      readonly group: number;
    }
  | undefined {
  const close = stat.lastIndexOf(')');
  if (close < 0) {
    return undefined;
  }
  // Fields after the command name: state (3), ppid (4), pgrp (5) ... starttime (22).
  const fields = stat.slice(close + 2).split(' ');
  return {
    state: fields[0] ?? '',
    ppid: Number(fields[1]),
    startTime: fields[19] ?? '',
    group: Number(fields[2]),
  };
}

/**
 * An unreadable process is unknown only when it is plausibly ours: a launch leader, or a descendant of
 * one. Anything else that cannot be read is ignored. It is never signalled, and it does not hold up a
 * stop. Without this rule an unrelated same-user process that cannot be read would block every stop.
 */
function unverifiable(pid: number, leaders: readonly number[]): Verdict {
  let current = pid;
  for (let hop = 0; hop < 16; hop += 1) {
    if (leaders.includes(current)) {
      return 'unknown';
    }
    const stat = readText(`/proc/${current}/stat`);
    if (stat.kind !== 'ok') {
      return 'ignore';
    }
    const parsed = parseStat(stat.text);
    if (parsed === undefined || parsed.ppid <= 1) {
      return 'ignore';
    }
    current = parsed.ppid;
  }
  return 'ignore';
}

/** The owner token from an environment block. Only the token value is returned, never other entries. */
function tokenFromEnviron(environ: string): string | undefined {
  for (const entry of environ.split('\0')) {
    if (entry.startsWith(`${OWNER_ENV}=`)) {
      return entry.slice(OWNER_ENV.length + 1);
    }
  }
  return undefined;
}

interface StatInfo {
  readonly state: string;
  readonly startTime: string;
  readonly group: number;
  readonly comm: string;
}

function readStat(pid: number): StatInfo | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const open = stat.indexOf('(');
    const close = stat.lastIndexOf(')');
    const fields = stat.slice(close + 2).split(' ');
    // Fields after the command name: state (3), ppid (4), pgrp (5) ... starttime (22).
    return {
      state: fields[0] ?? '',
      startTime: fields[19] ?? '',
      group: Number(fields[2]),
      comm: stat.slice(open + 1, close),
    };
  } catch {
    return undefined;
  }
}

function uidOf(pid: number): number | undefined {
  try {
    const match = /^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return match?.[1] === undefined ? undefined : Number(match[1]);
  } catch {
    return undefined;
  }
}

/** The owner token in a process's environment, or undefined. Only the token is kept; values are never printed. */
function tokenOf(pid: number): string | undefined {
  try {
    const env = readFileSync(`/proc/${pid}/environ`, 'utf8');
    for (const entry of env.split('\0')) {
      if (entry.startsWith(`${OWNER_ENV}=`)) {
        return entry.slice(OWNER_ENV.length + 1);
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keeps only absolute filesystem paths from cwd and open-file links. Pseudo-links such as
 * `socket:[N]`, `pipe:[N]` or `anon_inode:[…]` name no file and are dropped, so they cannot match.
 */
export function linkPaths(links: readonly string[]): string[] {
  return links
    .filter((link) => link.startsWith('/'))
    .map((link) => link.replace(/ \(deleted\)$/, ''));
}

function cwdOf(pid: number): string | undefined {
  try {
    return readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, '');
  } catch {
    return undefined;
  }
}

function openFilesOf(pid: number): string[] {
  try {
    return readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      try {
        return [readlinkSync(`/proc/${pid}/fd/${fd}`).replace(/ \(deleted\)$/, '')];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

interface PsRow {
  readonly pid: number;
  readonly pgid: number;
  readonly state: string;
  readonly comm: string;
}

function psRows(): string {
  return execFileSync('ps', ['-eo', 'pid=,pgid=,stat=,comm='], { encoding: 'utf8' });
}

function parsePs(text: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined && match[3] !== undefined) {
      rows.push({
        pid: Number(match[1]),
        pgid: Number(match[2]),
        state: match[3],
        comm: match[4] ?? '',
      });
    }
  }
  return rows;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
