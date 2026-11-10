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
 * instance and it runs as the same user. Every signal is preceded by a fresh read of the pid: the
 * same user, start time, token and group must still match the scan, so an identity that cannot be
 * read in full is never signalled.
 *
 * A process that has once been positively verified stays remembered, per reader, until it exits, until
 * its pid names a different process, or until its pid leaves the process list. If it later becomes
 * unreadable (for example after it is reparented), it counts as unknown only for the stop of the launch
 * whose token it carries, and for the run-wide sweep. A stop of a sibling launch ignores it, so a
 * sibling's unreadable child never holds up another launch. Waiting continues within the bounds, and a
 * stop that cannot verify its own remembered process fails. A process that was never verified and cannot
 * be read is ignored, unless it is a launch leader or a descendant of one.
 *
 * Neither the working directory nor an open file proves ownership. A process under a fixture path
 * without a matching token is reported and left untouched. Messages carry only pid, state and
 * process name. Command lines and environment values are never read into messages.
 *
 * Off Linux there is no /proc. Ownership then falls back to the process group a launch created, and a
 * group is signalled only while its leader is still alive. Members of a group whose leader has exited
 * cannot be verified, so they are never signalled and the fallback cannot wait for them.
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
/** How far up the parent chain an unverified unreadable process is followed to find a launch leader. */
const MAX_ANCESTRY_HOPS = 16;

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
const RUN_TOKEN_PREFIX = `${RUN_ID}:`;
let launchCount = 0;
const active = new Map<string, OwnedLaunch>();
const HAS_PROC = process.platform === 'linux' && existsSync('/proc/self/environ');

/** The prefix of every owner token this module instance mints. */
export function runTokenPrefix(): string {
  return RUN_TOKEN_PREFIX;
}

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
 * (Linux) or ps and process groups (elsewhere). Tests substitute a recorded /proc, or a mocked table,
 * so identity checks can be exercised without touching the host.
 */
export interface ProcIo {
  /**
   * Live processes of this user that carry a token matching `match`, plus the count of processes that
   * are unknown at this moment. A remembered identity is unknown only when its token matches `match`,
   * which is the stop of its own launch or the run-wide sweep; a sibling launch's stop ignores it. A launch
   * leader, or a descendant of one, that cannot be read is also unknown. An unknown process is not known
   * to be gone.
   */
  survey(match: (token: string) => boolean, leaders: readonly number[]): Survey;
  /** The current identity of `pid`, or undefined when it cannot be read in full. */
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

/** A read of a /proc file. */
export type ProcRead =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed' };

/**
 * The /proc reader the Linux table uses. It is injectable, so the real classification can run against
 * recorded processes; the default reads the host.
 */
export interface ProcFs {
  /** Every pid to consider. */
  pids(): number[];
  /** Reads one file, such as `/proc/<pid>/stat`. */
  read(file: string): ProcRead;
  /** Cwd and open-file link targets of a pid, for diagnostics only. */
  links(pid: number): string[];
}

/** A raw signal sender. Injectable so the signalling path can be exercised without signalling. */
export type RawKill = (target: number, signal: NodeJS.Signals) => void;

export const realProcFs: ProcFs = {
  pids: listPidsOnHost,
  read: readFileOnHost,
  links: (pid) => [cwdOf(pid) ?? '', ...openFilesOf(pid)],
};

export const realKill: RawKill = (target, signal) => {
  process.kill(target, signal);
};

/** Sends one signal. A target that has already gone counts as sent; any other error is raised. */
export function signalTolerant(kill: RawKill, target: number, signal: NodeJS.Signals): void {
  try {
    kill(target, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw error;
    }
  }
}

/** Spawns a process as its own group leader, carrying a fresh owner token. */
export function launchOwned(
  argv: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): OwnedLaunch {
  const [command = '', ...args] = argv;
  launchCount += 1;
  const token = `${RUN_TOKEN_PREFIX}${launchCount}`;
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
  options: {
    readonly io?: ProcIo;
    readonly fixtureRoots?: readonly string[];
    readonly graceMs?: number;
    readonly killMs?: number;
  } = {},
): Promise<string[]> {
  const io = options.io ?? defaultIo();
  const leaders = [...active.values()]
    .filter((launch) => launch.token.startsWith(RUN_TOKEN_PREFIX) && launch.child.pid !== undefined)
    .map((launch) => launch.child.pid as number);
  await terminate(io, (token) => token.startsWith(RUN_TOKEN_PREFIX), {
    leaders,
    graceMs: options.graceMs ?? DEFAULT_GRACE_MS,
    killMs: options.killMs ?? DEFAULT_KILL_MS,
  });
  for (const token of [...active.keys()]) {
    if (token.startsWith(RUN_TOKEN_PREFIX)) {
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
    const owned = token !== undefined && token.startsWith(RUN_TOKEN_PREFIX);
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

/**
 * The Linux process table. It reads through `proc` and signals through `rawKill`; the defaults read the
 * host. Only same-user processes are considered.
 */
export function linuxIo(proc: ProcFs = realProcFs, rawKill: RawKill = realKill): ProcIo {
  const myUid = process.getuid?.() ?? -1;
  const registry = registryFor(proc);
  return {
    survey(match, leaders) {
      const records: OwnedRecord[] = [];
      let unknown = 0;
      const context: Context = { proc, registry, myUid, match, leaders };
      const listed = proc.pids();
      // A pid that has left the process list no longer has a remembered identity.
      const present = new Set(listed);
      for (const pid of [...registry.keys()]) {
        if (!present.has(pid)) {
          registry.delete(pid);
        }
      }
      for (const pid of listed) {
        const verdict = classify(context, pid);
        if (verdict === 'unknown') {
          unknown += 1;
        } else if (verdict !== 'ignore') {
          records.push(verdict);
        }
      }
      return { records, unknown };
    },
    identity(pid) {
      const status = proc.read(`/proc/${pid}/status`);
      const stat = proc.read(`/proc/${pid}/stat`);
      if (status.kind !== 'ok' || stat.kind !== 'ok') {
        return undefined;
      }
      const uid = parseUid(status.text);
      const parsed = parseStat(stat.text);
      if (
        uid === undefined ||
        parsed === undefined ||
        parsed.state === 'Z' ||
        parsed.state === 'X'
      ) {
        return undefined;
      }
      // A fresh identity needs a readable token: without one nothing may be signalled.
      const token = tokenOf(proc, pid);
      if (token === undefined) {
        return undefined;
      }
      return { uid, startTime: parsed.startTime, token, group: parsed.group };
    },
    deliver(record, signal) {
      signalTolerant(rawKill, record.pid, signal);
    },
    list() {
      return proc.pids();
    },
    describe(pid) {
      const stat = proc.read(`/proc/${pid}/stat`);
      if (stat.kind !== 'ok') {
        return undefined;
      }
      const parsed = parseStat(stat.text);
      return parsed === undefined ? undefined : { state: parsed.state, comm: parsed.comm };
    },
    paths(pid) {
      return linkPaths(proc.links(pid));
    },
    tokenOf(pid) {
      return tokenOf(proc, pid);
    },
  };
}

/**
 * A group-based table for platforms without /proc. A group is signalled only while its leader lives,
 * and every signal goes through `rawKill`, where a group that has already gone counts as sent.
 */
export function groupIo(
  getLeaders: () => readonly LaunchHandle[],
  readPs: () => string = psRows,
  rawKill: RawKill = realKill,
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
      signalTolerant(rawKill, -record.group, signal);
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
  // Survivors receive SIGKILL. With only unknowns left nothing is signalled, but the bounded final wait
  // still runs, so a process that disappears within the window is seen to be gone.
  if (left.records.length > 0) {
    sendNew(io, left.records, 'SIGKILL', killed);
  }
  if (left.records.length > 0 || left.unknown > 0) {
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
  return `owned processes could not be verified within the stop bounds: ${left.unknown} process(es) could not be read; further signals need a fresh read of their identity`;
}

/**
 * Polls until the table is quiet: no owned process and nothing unknown, on `QUIET_SCANS` scans in a
 * row. Stops at the deadline, returning whatever is left. `onFound` sees every scan's records.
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

// The Linux classification.

type Verdict = OwnedRecord | 'ignore' | 'unknown';

interface VerifiedIdentity {
  readonly startTime: string;
  readonly token: string;
}

/** Positively verified identities, per reader, so stops and sweeps share what has been proven. */
const registries = new WeakMap<ProcFs, Map<number, VerifiedIdentity>>();

function registryFor(proc: ProcFs): Map<number, VerifiedIdentity> {
  let registry = registries.get(proc);
  if (registry === undefined) {
    registry = new Map();
    registries.set(proc, registry);
  }
  return registry;
}

interface Context {
  readonly proc: ProcFs;
  readonly registry: Map<number, VerifiedIdentity>;
  readonly myUid: number;
  readonly match: (token: string) => boolean;
  readonly leaders: readonly number[];
}

/**
 * Classifies one pid. A process is `ignore` when it is gone, a zombie, another user's, or carries no
 * token of this run's kind. It is `unknown` when it cannot be read in full and either its remembered
 * identity matches the stop being run (its own launch, or the run-wide sweep), or it is a launch leader
 * or a descendant of one. A remembered identity of a sibling launch is ignored by this stop. Otherwise a
 * process that cannot be read is ignored. A readable process of this user with a token of this run is
 * verified, and that identity is remembered, so a later unreadable read cannot erase it. Fresh signal
 * authority is separate: every signal still requires a fresh read of user, start time, token and group.
 */
function classify(context: Context, pid: number): Verdict {
  const { proc, registry, myUid } = context;
  const status = proc.read(`/proc/${pid}/status`);
  if (status.kind === 'gone') {
    registry.delete(pid);
    return 'ignore';
  }
  const stat = proc.read(`/proc/${pid}/stat`);
  if (stat.kind === 'gone') {
    registry.delete(pid);
    return 'ignore';
  }
  const parsed = stat.kind === 'ok' ? parseStat(stat.text) : undefined;
  let known = registry.get(pid);
  if (known !== undefined && parsed !== undefined && parsed.startTime !== known.startTime) {
    // The pid names a different process now: the remembered identity has gone.
    registry.delete(pid);
    known = undefined;
  }
  const unreadable = (): Verdict => {
    if (known === undefined) {
      return unverifiable(context, pid);
    }
    // A remembered identity counts only for the launch that owns its token. A sibling's child stays out of
    // this stop; its own stop and the run-wide sweep still fail closed on it.
    return context.match(known.token) ? 'unknown' : 'ignore';
  };
  if (status.kind === 'failed' || parsed === undefined) {
    return unreadable();
  }
  const uid = parseUid(status.text);
  if (uid === undefined) {
    return unreadable();
  }
  if (uid !== myUid) {
    registry.delete(pid);
    return 'ignore';
  }
  if (parsed.state === 'Z' || parsed.state === 'X') {
    registry.delete(pid);
    return 'ignore';
  }
  const environ = proc.read(`/proc/${pid}/environ`);
  if (environ.kind === 'gone') {
    registry.delete(pid);
    return 'ignore';
  }
  if (environ.kind === 'failed' || environ.text === '') {
    return unreadable();
  }
  const token = tokenFromEnviron(environ.text);
  if (token === undefined || !token.startsWith(RUN_TOKEN_PREFIX)) {
    registry.delete(pid);
    return 'ignore';
  }
  registry.set(pid, { startTime: parsed.startTime, token });
  if (!context.match(token)) {
    return 'ignore';
  }
  return { pid, uid, startTime: parsed.startTime, token, group: parsed.group };
}

/**
 * A process that was never verified and cannot be read is unknown only when it is plausibly ours: a
 * launch leader, or a descendant of one reached through the parent chain. Anything else that cannot be
 * read is ignored. It is never signalled, and it does not hold up a stop. Without this rule an
 * unrelated same-user process that cannot be read would block every stop.
 */
function unverifiable(context: Context, pid: number): Verdict {
  let current = pid;
  for (let hop = 0; hop < MAX_ANCESTRY_HOPS; hop += 1) {
    if (context.leaders.includes(current)) {
      return 'unknown';
    }
    const stat = context.proc.read(`/proc/${current}/stat`);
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

function parseUid(status: string): number | undefined {
  const match = /^Uid:\s+(\d+)/m.exec(status);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

function parseStat(stat: string):
  | {
      readonly state: string;
      readonly ppid: number;
      readonly startTime: string;
      readonly group: number;
      readonly comm: string;
    }
  | undefined {
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) {
    return undefined;
  }
  // Fields after the command name: state (3), ppid (4), pgrp (5) ... starttime (22).
  const fields = stat.slice(close + 2).split(' ');
  return {
    state: fields[0] ?? '',
    ppid: Number(fields[1]),
    startTime: fields[19] ?? '',
    group: Number(fields[2]),
    comm: stat.slice(open + 1, close),
  };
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

/** The owner token of a pid, read fresh. Undefined when the environment cannot be read. */
function tokenOf(proc: ProcFs, pid: number): string | undefined {
  const environ = proc.read(`/proc/${pid}/environ`);
  return environ.kind === 'ok' ? tokenFromEnviron(environ.text) : undefined;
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

// The host reader.

function readFileOnHost(file: string): ProcRead {
  try {
    return { kind: 'ok', text: readFileSync(file, 'utf8') };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ESRCH' ? { kind: 'gone' } : { kind: 'failed' };
  }
}

function listPidsOnHost(): number[] {
  const pids: number[] = [];
  for (const name of readdirSync('/proc')) {
    if (/^\d+$/.test(name) && Number(name) !== process.pid) {
      pids.push(Number(name));
    }
  }
  return pids;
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
        return [readlinkSync(`/proc/${pid}/fd/${fd}`)];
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
