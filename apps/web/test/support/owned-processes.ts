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
 * inherit it. A process counts as owned only when its token was minted by this module instance
 * and it runs as the same user. Signals are sent only to owned processes, each re-checked
 * (start time and token) just before it is signalled.
 *
 * Neither the working directory nor an open file proves ownership. A process under a fixture
 * path without a matching token is reported and left untouched. Environment values are never
 * printed; only pid, state, command name and the start of the command line appear in messages.
 *
 * To find tokens, the scan reads the environment of same-user processes in memory and compares
 * only the token prefix. It signals nothing that does not match.
 *
 * Off Linux there is no /proc, so ownership falls back to membership of the process group this
 * module created for each launch (the group leader is the pid it spawned).
 *
 * This module bounds and attributes the teardown of the suite's own processes. It does not
 * establish the cause of the CI `ENOTEMPTY` (issue #1049): that cause remains unproven.
 */

/** Environment variable carrying the owner token. */
export const OWNER_ENV = 'CTR_WEB_TEST_OWNER';

const RUN_ID = randomUUID();
let launchCount = 0;
const POLL_MS = 25;
const EXIT_OBSERVE_MS = 1_000;
export const DEFAULT_GRACE_MS = 5_000;
export const DEFAULT_KILL_MS = 5_000;
const HAS_PROC = process.platform === 'linux' && existsSync('/proc/self/environ');

export interface OwnedLaunch {
  readonly child: ChildProcess;
  readonly exit: Promise<number | null>;
  readonly token: string;
  output(): string;
}

export interface OwnedRecord {
  readonly pid: number;
  readonly token: string;
  readonly startTime: string;
  readonly state: string;
  readonly group: number;
}

export interface StopOptions {
  /** Bounded wait after SIGTERM before escalating. */
  readonly graceMs?: number;
  /** Bounded wait after SIGKILL before reporting survivors. */
  readonly killMs?: number;
  /** Test seam: replaces signal delivery, so the bounded failure path can be exercised. */
  readonly deliver?: (records: readonly OwnedRecord[], signal: NodeJS.Signals) => void;
}

const active = new Map<string, OwnedLaunch>();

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
  });
  const launch: OwnedLaunch = { child, exit, token, output: () => captured };
  active.set(token, launch);
  return launch;
}

/**
 * Stops every owned process of one launch: SIGTERM, a bounded wait for the whole set to be
 * gone (the leader may already have exited), SIGKILL, and a bounded final wait. Throws with
 * the survivors if any remain.
 */
export async function stopOwned(launch: OwnedLaunch, options: StopOptions = {}): Promise<void> {
  await terminate((token) => token === launch.token, options);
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
 * Stops every owned process of this module instance. Returns the unowned processes whose
 * working directory or open file lies under `fixtureRoots`: they are reported, never signalled.
 */
export async function sweepOwned(
  options: { readonly fixtureRoots?: readonly string[] } = {},
): Promise<string[]> {
  await terminate((token) => token.startsWith(`${RUN_ID}:`), {});
  for (const token of [...active.keys()]) {
    if (token.startsWith(`${RUN_ID}:`)) {
      active.delete(token);
    }
  }
  return (options.fixtureRoots ?? []).flatMap((root) => diagnoseFixture(root));
}

/**
 * Removes one fixture directory after checking it is exactly a real directory, directly inside
 * `root`, with the expected name prefix. A symbolic link at any of these places is refused, and
 * `rmSync` never follows links, so a link into the checkout cannot pull its target away. Errors
 * are not caught here: a live writer must stay visible.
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
export function diagnoseFixture(dir: string): string[] {
  if (!HAS_PROC) {
    return [];
  }
  const root = realpathSync(dir);
  const lines: string[] = [];
  for (const info of listSameUserProcesses()) {
    const paths = [cwdOf(info.pid), ...openFilesOf(info.pid)];
    if (!paths.some((p) => p !== undefined && isWithin(p, root))) {
      continue;
    }
    const token = ownerTokenOf(info.pid);
    const owned = token !== undefined && token.startsWith(`${RUN_ID}:`);
    lines.push(
      `pid ${info.pid} ${owned ? 'owned' : 'NOT owned, left untouched'} state ${info.state} ${commandName(info.pid)}`,
    );
  }
  return lines;
}

// --- internals --------------------------------------------------------------

async function terminate(match: (token: string) => boolean, options: StopOptions): Promise<void> {
  const grace = options.graceMs ?? DEFAULT_GRACE_MS;
  const kill = options.killMs ?? DEFAULT_KILL_MS;
  const deliver = options.deliver ?? deliverSignal;
  // Every owned process gets SIGTERM once, including children that appear during the grace wait.
  const termed = new Set<number>();
  const terminateNew = (records: readonly OwnedRecord[]): void => {
    const fresh = records.filter((record) => !termed.has(record.pid));
    for (const record of fresh) {
      termed.add(record.pid);
    }
    deliver(fresh, 'SIGTERM');
  };
  let left = await waitForNone(match, grace, terminateNew);
  if (left.length > 0) {
    deliver(left, 'SIGKILL');
    left = await waitForNone(match, kill, () => {});
  }
  if (left.length > 0) {
    throw new Error(
      `owned processes still running after SIGKILL: ${left.map(describeRecord).join('; ')}`,
    );
  }
}

/** Polls until no owned process matches or `ms` elapses; `onFound` sees every scan's matches. */
async function waitForNone(
  match: (token: string) => boolean,
  ms: number,
  onFound: (records: readonly OwnedRecord[]) => void,
): Promise<OwnedRecord[]> {
  const deadline = Date.now() + ms;
  for (;;) {
    const left = scanOwned(match);
    onFound(left);
    if (left.length === 0 || Date.now() >= deadline) {
      return left;
    }
    await sleep(POLL_MS);
  }
}

function scanOwned(match: (token: string) => boolean): OwnedRecord[] {
  if (!HAS_PROC) {
    return scanByGroup(match);
  }
  const records: OwnedRecord[] = [];
  for (const info of listSameUserProcesses()) {
    const token = ownerTokenOf(info.pid);
    if (token !== undefined && match(token)) {
      records.push({ ...info, token });
    }
  }
  return records;
}

function scanByGroup(match: (token: string) => boolean): OwnedRecord[] {
  const leaders = [...active.values()].filter((launch) => match(launch.token));
  if (leaders.length === 0) {
    return [];
  }
  const records: OwnedRecord[] = [];
  const rows = execFileSync('ps', ['-eo', 'pid=,pgid=,stat='], { encoding: 'utf8' }).split('\n');
  for (const row of rows) {
    const parts = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(row);
    if (parts?.[1] === undefined || parts[2] === undefined || parts[3] === undefined) {
      continue;
    }
    const pgid = Number(parts[2]);
    const leader = leaders.find((launch) => launch.child.pid === pgid);
    if (leader !== undefined && !parts[3].startsWith('Z')) {
      records.push({
        pid: Number(parts[1]),
        token: leader.token,
        startTime: '',
        state: parts[3],
        group: pgid,
      });
    }
  }
  return records;
}

function deliverSignal(records: readonly OwnedRecord[], signal: NodeJS.Signals): void {
  for (const record of records) {
    if (HAS_PROC) {
      // Re-check identity just before signalling: the same pid, the same start time, the same token.
      const info = readProc(record.pid);
      if (
        info === undefined ||
        info.startTime !== record.startTime ||
        ownerTokenOf(record.pid) !== record.token
      ) {
        continue;
      }
      signalOne(record.pid, signal);
    } else {
      // Off Linux the group was created by this module for its own launch.
      signalOne(-record.group, signal);
    }
  }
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

interface ProcInfo {
  readonly pid: number;
  readonly state: string;
  readonly startTime: string;
  readonly group: number;
}

function readProc(pid: number): ProcInfo | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    // Fields after the command name: state (3), ppid (4), pgrp (5) ... starttime (22).
    return {
      pid,
      state: fields[0] ?? '',
      startTime: fields[19] ?? '',
      group: Number(fields[2]),
    };
  } catch {
    return undefined;
  }
}

/** Live processes of this user, excluding this one, zombies and exited processes. */
function listSameUserProcesses(): ProcInfo[] {
  const myUid = process.getuid?.();
  const out: ProcInfo[] = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) {
      continue;
    }
    const pid = Number(name);
    const info = readProc(pid);
    if (info === undefined || info.state === 'Z' || info.state === 'X' || uidOf(pid) !== myUid) {
      continue;
    }
    out.push(info);
  }
  return out;
}

function uidOf(pid: number): number | undefined {
  try {
    const match = /^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return match?.[1] === undefined ? undefined : Number(match[1]);
  } catch {
    return undefined;
  }
}

/** The owner token in a process's environment, or undefined. Values are never returned to output. */
function ownerTokenOf(pid: number): string | undefined {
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

function commandName(pid: number): string {
  try {
    const comm = readFileSync(`/proc/${pid}/comm`, 'utf8').trim();
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
    return `${comm} "${cmdline.slice(0, 100)}"`;
  } catch {
    return '(exited)';
  }
}

function describeRecord(record: OwnedRecord): string {
  return `pid ${record.pid} state ${record.state} ${HAS_PROC ? commandName(record.pid) : ''}`.trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
