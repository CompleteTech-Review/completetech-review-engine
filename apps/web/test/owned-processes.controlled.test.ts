import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  diagnoseFixture,
  groupIo,
  linkPaths,
  linuxIo,
  OWNER_ENV,
  type ProcFs,
  type ProcRead,
  type RawKill,
  runTokenPrefix,
  removeFixtureDiagnosed,
  type OwnedLaunch,
  type OwnedRecord,
  type ProcIo,
  type Survey,
  stopAllOwned,
  stopOwned,
  sweepOwned,
  SUITE_TEARDOWN_TIMEOUT_MS,
  TEARDOWN_HOOK_TIMEOUT_MS,
  teardownSuite,
  worstCaseStopMs,
} from './support/owned-processes';

// Controlled adapters only. Nothing here spawns a process, reads /proc, or sends a signal to the host:
// every process is an entry in a FakeTable, and every signal is a recorded delivery. These tests can
// therefore check identity re-checks, escalation and teardown ordering without any hostile operation.

const TOKEN = 'controlled-run:1';
const OTHER_TOKEN = 'controlled-run:2';
const UID = 4242;
const LEADER = 1000;

interface FakeProc {
  pid: number;
  uid: number;
  startTime: string;
  token: string | undefined;
  group: number;
  state: string;
  comm: string;
  paths: string[];
  /** Signals this process does not act on. */
  ignores: Set<NodeJS.Signals>;
  /** On SIGTERM the process exits after this many further scans. Undefined: it exits at once. */
  gracefulScans?: number;
  /** Scans left before a graceful exit, set once SIGTERM has landed. */
  exitAfter?: number;
  /** Surveys for which this process cannot be read (it is present, but not yet readable). */
  unreadableSurveys?: number;
}

interface Delivery {
  readonly pid: number;
  readonly startTime: string;
  readonly signal: NodeJS.Signals;
}

class FakeTable implements ProcIo {
  readonly procs = new Map<number, FakeProc>();
  readonly deliveries: Delivery[] = [];
  readonly exitHandlers = new Map<number, () => void>();
  scans = 0;
  /** Called at the start of each scan. */
  onScan?: (count: number, table: FakeTable) => void;
  /** Called after a scan has produced its records, before any signal is sent. */
  afterScan?: (records: readonly OwnedRecord[], table: FakeTable) => void;
  /** Called after a signal is recorded, before it takes effect. */
  onDeliver?: (pid: number, signal: NodeJS.Signals, table: FakeTable) => void;

  add(init: Partial<FakeProc> & { pid: number }): FakeProc {
    const proc: FakeProc = {
      uid: UID,
      startTime: '100',
      token: TOKEN,
      group: init.pid,
      state: 'S',
      comm: 'node',
      paths: [],
      ignores: new Set(),
      ...init,
    };
    this.procs.set(proc.pid, proc);
    return proc;
  }

  remove(pid: number): void {
    this.procs.delete(pid);
    this.exitHandlers.get(pid)?.();
  }

  survey(match: (token: string) => boolean, _leaders: readonly number[] = []): Survey {
    this.scans += 1;
    this.onScan?.(this.scans, this);
    for (const proc of [...this.procs.values()]) {
      if (proc.exitAfter !== undefined) {
        proc.exitAfter -= 1;
        if (proc.exitAfter <= 0) {
          this.remove(proc.pid);
        }
      }
    }
    const records: OwnedRecord[] = [];
    let unknown = 0;
    for (const proc of this.procs.values()) {
      if (proc.unreadableSurveys !== undefined && proc.unreadableSurveys > 0) {
        proc.unreadableSurveys -= 1;
        unknown += 1;
        continue;
      }
      if (
        proc.state === 'Z' ||
        proc.uid !== UID ||
        proc.token === undefined ||
        !match(proc.token)
      ) {
        continue;
      }
      records.push({
        pid: proc.pid,
        uid: proc.uid,
        startTime: proc.startTime,
        token: proc.token,
        group: proc.group,
      });
    }
    this.afterScan?.(records, this);
    return { records, unknown };
  }

  identity(pid: number) {
    const proc = this.procs.get(pid);
    if (proc === undefined || proc.state === 'Z' || (proc.unreadableSurveys ?? 0) > 0) {
      return undefined;
    }
    return { uid: proc.uid, startTime: proc.startTime, token: proc.token, group: proc.group };
  }

  deliver(record: OwnedRecord, signal: NodeJS.Signals): void {
    this.deliveries.push({ pid: record.pid, startTime: record.startTime, signal });
    this.onDeliver?.(record.pid, signal, this);
    const proc = this.procs.get(record.pid);
    if (proc === undefined || proc.ignores.has(signal)) {
      return;
    }
    if (signal === 'SIGTERM') {
      if (proc.gracefulScans === undefined) {
        this.remove(record.pid);
      } else {
        proc.exitAfter = proc.gracefulScans;
      }
      return;
    }
    this.remove(record.pid);
  }

  list(): number[] {
    return [...this.procs.keys()];
  }

  describe(pid: number) {
    const proc = this.procs.get(pid);
    return proc === undefined ? undefined : { state: proc.state, comm: proc.comm };
  }

  paths(pid: number): string[] {
    return linkPaths(this.procs.get(pid)?.paths ?? []);
  }

  tokenOf(pid: number): string | undefined {
    return this.procs.get(pid)?.token;
  }

  signalsTo(pid: number): NodeJS.Signals[] {
    return this.deliveries.filter((d) => d.pid === pid).map((d) => d.signal);
  }
}

/** A launch whose leader is an entry in the table. The leader's exit resolves `exit`. */
function fakeLaunch(table: FakeTable, leader = LEADER, token = TOKEN): OwnedLaunch {
  const child = { pid: leader, exitCode: null as number | null, signalCode: null };
  let resolveExit: (code: number | null) => void = () => undefined;
  const exit = new Promise<number | null>((resolve) => {
    resolveExit = resolve;
  });
  table.exitHandlers.set(leader, () => {
    child.exitCode = 0;
    resolveExit(0);
  });
  table.add({ pid: leader, token, group: leader, comm: 'sh' });
  return { child: child as unknown as ChildProcess, exit, token, output: () => '' };
}

/** A launch whose leader has already exited (its member stays behind in the table). */
function exitedLaunch(table: FakeTable, leader = LEADER, token = TOKEN): OwnedLaunch {
  const launch = fakeLaunch(table, leader, token);
  table.remove(leader);
  return launch;
}

/** The rejection of a promise that must reject. Fails the test if it resolves. */
async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a rejection');
}

const FAST = { graceMs: 150, killMs: 150 } as const;

describe('stopOwned with a controlled process table', () => {
  it('waits for a member with delayed termination and sends it no SIGKILL', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2001, gracefulScans: 3 });
    await stopOwned(launch, { io: table, graceMs: 5_000, killMs: 5_000 });
    expect(table.procs.has(2001)).toBe(false);
    expect(table.signalsTo(2001)).toEqual(['SIGTERM']);
    expect(table.scans).toBeGreaterThanOrEqual(3);
  });

  it('still signals and waits for members after the leader has exited first', async () => {
    const table = new FakeTable();
    const launch = exitedLaunch(table);
    table.add({ pid: 2002, gracefulScans: 2 });
    await stopOwned(launch, { io: table, ...FAST });
    expect(table.signalsTo(2002)).toEqual(['SIGTERM']);
    expect(table.procs.has(2002)).toBe(false);
  });

  it('escalates to SIGKILL once for a member that ignores SIGTERM', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2003, ignores: new Set(['SIGTERM']) });
    await stopOwned(launch, { io: table, graceMs: 80, killMs: 1_000 });
    expect(table.signalsTo(2003)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(table.procs.has(2003)).toBe(false);
  });

  it('gives a child created during the grace wait a SIGTERM, not only the escalation SIGKILL', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2004, ignores: new Set(['SIGTERM']) });
    table.onScan = (count, t) => {
      if (count === 2) {
        t.add({ pid: 2005, gracefulScans: 1 });
      }
    };
    await stopOwned(launch, { io: table, graceMs: 500, killMs: 500 });
    expect(table.signalsTo(2005), 'the late child was not sent SIGTERM').toEqual(['SIGTERM']);
  });

  it('gives a child created during escalation a SIGKILL', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2006, ignores: new Set(['SIGTERM']) });
    table.onDeliver = (pid, signal, t) => {
      if (pid === 2006 && signal === 'SIGKILL') {
        // The parent forks as it is being killed: the child appears before the next kill-phase scan.
        t.add({ pid: 2008, ignores: new Set(['SIGTERM']) });
      }
    };
    await stopOwned(launch, { io: table, graceMs: 80, killMs: 1_000 });
    expect(table.signalsTo(2008), 'the late child was not sent SIGKILL').toEqual(['SIGKILL']);
    expect(table.procs.has(2008)).toBe(false);
  });

  it('reports survivors with pid, state and name only, never the token, within the bound', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2009, ignores: new Set(['SIGTERM', 'SIGKILL']), comm: 'stubborn' });
    const started = Date.now();
    const error = await rejectionOf(stopOwned(launch, { io: table, graceMs: 100, killMs: 100 }));
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/still running after SIGKILL/);
    expect(error.message).toContain('pid 2009 state S stubborn');
    expect(error.message).not.toContain(TOKEN);
    expect(error.message).not.toContain('CTR_WEB_TEST_OWNER');
    expect(Date.now() - started).toBeLessThan(1_500);
  });

  it('does not signal a pid whose start time changed after the scan (identity from the scan)', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2010, startTime: '111', gracefulScans: 2 });
    let mutated = false;
    table.afterScan = (records, t) => {
      if (!mutated && records.some((r) => r.pid === 2010)) {
        mutated = true;
        const proc = t.procs.get(2010);
        if (proc !== undefined) {
          proc.startTime = '999';
        }
      }
    };
    await stopOwned(launch, { io: table, ...FAST });
    const deliveries = table.deliveries.filter((d) => d.pid === 2010);
    expect(
      deliveries.some((d) => d.startTime === '111'),
      'the old identity was signalled',
    ).toBe(false);
    expect(deliveries.some((d) => d.startTime === '999')).toBe(true);
  });

  it('does not signal a process whose token changed after the scan', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2011, ignores: new Set(['SIGTERM', 'SIGKILL']) });
    table.afterScan = (records, t) => {
      if (records.some((r) => r.pid === 2011)) {
        const proc = t.procs.get(2011);
        if (proc !== undefined) {
          proc.token = OTHER_TOKEN;
        }
      }
    };
    await stopOwned(launch, { io: table, ...FAST });
    expect(table.signalsTo(2011), 'a process that is no longer ours was signalled').toEqual([]);
  });

  it('does not signal a process whose user changed after the scan', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2012, ignores: new Set(['SIGTERM', 'SIGKILL']) });
    table.afterScan = (records, t) => {
      if (records.some((r) => r.pid === 2012)) {
        const proc = t.procs.get(2012);
        if (proc !== undefined) {
          proc.uid = UID + 1;
        }
      }
    };
    await stopOwned(launch, { io: table, ...FAST });
    expect(table.signalsTo(2012), 'a process of another user was signalled').toEqual([]);
  });

  it('does not signal a process that became a zombie after the scan', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 2013, ignores: new Set(['SIGTERM', 'SIGKILL']) });
    table.afterScan = (records, t) => {
      if (records.some((r) => r.pid === 2013)) {
        const proc = t.procs.get(2013);
        if (proc !== undefined) {
          proc.state = 'Z';
        }
      }
    };
    await stopOwned(launch, { io: table, ...FAST });
    expect(table.signalsTo(2013)).toEqual([]);
  });

  it('signals a reused pid by its new identity, not by its old one', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 7, startTime: '1', gracefulScans: 1 });
    table.onScan = (count, t) => {
      if (count === 2) {
        // Pid 7 has exited and been reused by another process of this run.
        t.remove(7);
        t.add({ pid: 7, startTime: '2', ignores: new Set(['SIGTERM']) });
      }
    };
    await stopOwned(launch, { io: table, graceMs: 80, killMs: 500 });
    expect(
      table.deliveries.filter((d) => d.pid === 7 && d.startTime === '2').map((d) => d.signal),
    ).toEqual(['SIGTERM', 'SIGKILL']);
  });
});

// A recorded /proc: entries are plain data and every read is recorded. The real Linux classification in
// the helper reads through it, so these tests exercise that classification, not a copy of it.
const ME = process.getuid?.() ?? 0;
const OWN = `${runTokenPrefix()}1`;
const MATCH = (token: string): boolean => token === OWN;

interface RecordedProcess {
  uid: number;
  state: string;
  ppid: number;
  start: string;
  comm: string;
  /** The owner token in the environment, or null for an environment without one. */
  token: string | null;
  statusFails: boolean;
  statFails: boolean;
  environFails: boolean;
  environEmpty: boolean;
  present: boolean;
}

class RecordedProc implements ProcFs {
  readonly entries = new Map<number, RecordedProcess>();
  readonly reads: string[] = [];

  add(pid: number, init: Partial<RecordedProcess> = {}): RecordedProcess {
    const entry: RecordedProcess = {
      uid: ME,
      state: 'S',
      ppid: 1,
      start: '100',
      comm: 'node',
      token: OWN,
      statusFails: false,
      statFails: false,
      environFails: false,
      environEmpty: false,
      present: true,
      ...init,
    };
    this.entries.set(pid, entry);
    return entry;
  }

  pids(): number[] {
    return [...this.entries.keys()].filter((pid) => this.entries.get(pid)?.present === true);
  }

  read(file: string): ProcRead {
    this.reads.push(file);
    const match = /^\/proc\/(\d+)\/(status|stat|environ)$/.exec(file);
    if (match?.[1] === undefined || match[2] === undefined) {
      return { kind: 'gone' };
    }
    const pid = Number(match[1]);
    const entry = this.entries.get(pid);
    if (entry === undefined || !entry.present) {
      return { kind: 'gone' };
    }
    if (match[2] === 'status') {
      return entry.statusFails
        ? { kind: 'failed' }
        : {
            kind: 'ok',
            text: `Name:\tx\nUid:\t${entry.uid}\t${entry.uid}\t${entry.uid}\t${entry.uid}\n`,
          };
    }
    if (match[2] === 'stat') {
      if (entry.statFails) {
        return { kind: 'failed' };
      }
      // Fields after the command name: state, ppid, pgrp, 16 fields, starttime (the 20th).
      const after = [
        entry.state,
        String(entry.ppid),
        String(pid),
        ...Array(16).fill('0'),
        entry.start,
      ];
      return { kind: 'ok', text: `${pid} (${entry.comm}) ${after.join(' ')} 0 0\n` };
    }
    if (entry.environFails) {
      return { kind: 'failed' };
    }
    if (entry.environEmpty) {
      return { kind: 'ok', text: '' };
    }
    const environ =
      entry.token === null ? 'PATH=/bin\0' : `PATH=/bin\0${OWNER_ENV}=${entry.token}\0`;
    return { kind: 'ok', text: environ };
  }

  links(): string[] {
    return [];
  }

  readsOf(pid: number): string[] {
    return this.reads.filter((file) => file.startsWith(`/proc/${pid}/`));
  }
}

function recordedKill(): {
  readonly kills: Array<[number, NodeJS.Signals]>;
  readonly kill: RawKill;
} {
  const kills: Array<[number, NodeJS.Signals]> = [];
  return {
    kills,
    kill: (target, signal) => {
      kills.push([target, signal]);
    },
  };
}

/** A launch whose leader is already gone. Its members still carry the owner token. */
function goneLeader(pid: number): OwnedLaunch {
  return {
    child: { pid, exitCode: 0, signalCode: null } as unknown as ChildProcess,
    exit: Promise.resolve(0),
    token: OWN,
    output: () => '',
  };
}

describe('real Linux classification over a recorded /proc', () => {
  it('ignores another user’s process and never reads its environment', () => {
    const proc = new RecordedProc();
    proc.add(4001, { uid: ME + 1 });
    const { records, unknown } = linuxIo(proc, recordedKill().kill).survey(MATCH, []);
    expect(records).toEqual([]);
    expect(unknown).toBe(0);
    expect(proc.readsOf(4001).some((file) => file.endsWith('/environ'))).toBe(false);
  });

  it('counts an unreadable launch leader as unknown', () => {
    const proc = new RecordedProc();
    proc.add(4002, { statusFails: true });
    expect(linuxIo(proc, recordedKill().kill).survey(MATCH, [4002])).toEqual({
      records: [],
      unknown: 1,
    });
  });

  it('counts an unreadable descendant of a launch leader as unknown', () => {
    const proc = new RecordedProc();
    proc.add(4010, { ppid: 1 });
    proc.add(4011, { ppid: 4010, statusFails: true });
    expect(linuxIo(proc, recordedKill().kill).survey(MATCH, [4010]).unknown).toBe(1);
  });

  it('ignores an unreadable process that is neither a leader nor a descendant of one', () => {
    const proc = new RecordedProc();
    proc.add(4020, { ppid: 1, statusFails: true });
    expect(linuxIo(proc, recordedKill().kill).survey(MATCH, [4010])).toEqual({
      records: [],
      unknown: 0,
    });
  });

  it('ignores an unrelated process with an empty environment, and counts a leader with one as unknown', () => {
    const proc = new RecordedProc();
    proc.add(4030, { ppid: 1, environEmpty: true });
    proc.add(4031, { ppid: 1, environEmpty: true });
    const io = linuxIo(proc, recordedKill().kill);
    expect(io.survey(MATCH, []).unknown).toBe(0);
    expect(io.survey(MATCH, [4031]).unknown).toBe(1);
  });

  it('ignores zombies without reading their environment', () => {
    const proc = new RecordedProc();
    proc.add(4040, { state: 'Z' });
    expect(linuxIo(proc, recordedKill().kill).survey(MATCH, [])).toEqual({
      records: [],
      unknown: 0,
    });
    expect(proc.readsOf(4040).some((file) => file.endsWith('/environ'))).toBe(false);
  });

  it('keeps a verified detached child as unknown when its environment later becomes unreadable', () => {
    const proc = new RecordedProc();
    const entry = proc.add(4050, { ppid: 1 });
    const io = linuxIo(proc, recordedKill().kill);
    expect(io.survey(MATCH, []).records.map((record) => record.pid)).toEqual([4050]);
    entry.environFails = true;
    expect(io.survey(MATCH, [])).toEqual({ records: [], unknown: 1 });
  });

  it('forgets a verified identity once its pid names a different process', () => {
    const proc = new RecordedProc();
    const entry = proc.add(4060, { ppid: 1 });
    const io = linuxIo(proc, recordedKill().kill);
    expect(io.survey(MATCH, []).records).toHaveLength(1);
    entry.start = '999';
    entry.environFails = true;
    expect(io.survey(MATCH, [])).toEqual({ records: [], unknown: 0 });
  });

  it('never offers an unreadable identity for a signal', () => {
    const proc = new RecordedProc();
    const entry = proc.add(4070, { ppid: 1 });
    const io = linuxIo(proc, recordedKill().kill);
    expect(io.identity(4070)?.token).toBe(OWN);
    entry.environFails = true;
    expect(io.identity(4070)).toBeUndefined();
  });
});

describe('a verified child whose leader has gone stays accounted for', () => {
  it('keeps waiting on it, and sends it nothing after SIGTERM, while its environment is unreadable', async () => {
    const proc = new RecordedProc();
    proc.add(4101, { ppid: 1 });
    const { kills, kill } = recordedKill();
    const onKill = kill;
    const io = linuxIo(proc, (target, signal) => {
      onKill(target, signal);
      if (target === 4101 && signal === 'SIGTERM') {
        proc.entries.get(4101)!.environFails = true;
      }
    });
    await expect(stopOwned(goneLeader(4100), { io, graceMs: 80, killMs: 80 })).rejects.toThrow(
      'owned processes could not be verified within the stop bounds: 1 process(es) could not be read; further signals need a fresh read of their identity',
    );
    expect(kills).toEqual([[4101, 'SIGTERM']]);
  });

  it('finishes when the child exits after SIGTERM', async () => {
    const proc = new RecordedProc();
    proc.add(4102, { ppid: 1 });
    const { kills, kill } = recordedKill();
    const io = linuxIo(proc, (target, signal) => {
      kill(target, signal);
      if (target === 4102 && signal === 'SIGTERM') {
        proc.entries.get(4102)!.present = false;
      }
    });
    await stopOwned(goneLeader(4100), { io, graceMs: 200, killMs: 200 });
    expect(kills).toEqual([[4102, 'SIGTERM']]);
  });

  it('finishes when the pid is reused by another process after SIGTERM', async () => {
    const proc = new RecordedProc();
    proc.add(4103, { ppid: 1 });
    const { kills, kill } = recordedKill();
    const io = linuxIo(proc, (target, signal) => {
      kill(target, signal);
      if (target === 4103 && signal === 'SIGTERM') {
        const entry = proc.entries.get(4103)!;
        entry.start = '999';
        entry.environFails = true;
      }
    });
    await stopOwned(goneLeader(4100), { io, graceMs: 200, killMs: 200 });
    expect(kills).toEqual([[4103, 'SIGTERM']]);
  });
});

describe('the final window after only unknowns', () => {
  it('sends no SIGKILL when a process unknown at the grace deadline disappears within the window', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.procs.get(LEADER)!.unreadableSurveys = 6;
    table.onScan = (count, t) => {
      if (count === 7) {
        t.remove(LEADER);
      }
    };
    await stopOwned(launch, { io: table, graceMs: 60, killMs: 2_000 });
    expect(table.signalsTo(LEADER)).not.toContain('SIGKILL');
  });

  it('reports a process that stays unknown without claiming that a signal was sent', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.procs.get(LEADER)!.unreadableSurveys = 1_000_000;
    const error = await rejectionOf(stopOwned(launch, { io: table, graceMs: 60, killMs: 60 }));
    expect(error.message).toMatch(/could not be verified within the stop bounds/);
    expect(table.signalsTo(LEADER)).toEqual([]);
  });
});

// A remembered identity counts as unknown only for the launch whose token it carries.
const OWN_B = `${runTokenPrefix()}2`;

/** A launch whose leader is already gone, for a given owner token. */
function goneLaunch(pid: number, token: string): OwnedLaunch {
  return {
    child: { pid, exitCode: 0, signalCode: null } as unknown as ChildProcess,
    exit: Promise.resolve(0),
    token,
    output: () => '',
  };
}

describe('a remembered identity counts only for the launch that owns it', () => {
  /** Launch B's member is remembered by an earlier pass, then becomes unreadable. */
  function siblingSetup(): {
    readonly proc: RecordedProc;
    readonly io: ProcIo;
    readonly kills: Array<[number, NodeJS.Signals]>;
  } {
    const proc = new RecordedProc();
    proc.add(4201, { ppid: 1, token: OWN_B });
    const { kills, kill } = recordedKill();
    const io = linuxIo(proc, kill);
    io.survey((token) => token === OWN_B, []);
    proc.entries.get(4201)!.environFails = true;
    return { proc, io, kills };
  }

  it('a sibling launch’s unreadable child does not hold up another launch’s stop', async () => {
    const { io, kills } = siblingSetup();
    await stopOwned(goneLaunch(4200, OWN), { io, graceMs: 80, killMs: 80 });
    expect(kills).toEqual([]);
  });

  it('the stop of the launch that owns the unreadable child still fails closed on it', async () => {
    const { io, kills } = siblingSetup();
    await expect(
      stopOwned(goneLaunch(4200, OWN_B), { io, graceMs: 80, killMs: 80 }),
    ).rejects.toThrow(/could not be verified within the stop bounds/);
    expect(kills).toEqual([]);
  });

  it('the run-wide sweep still fails closed on the unreadable child', async () => {
    const { io, kills } = siblingSetup();
    await expect(sweepOwned({ io, fixtureRoots: [], graceMs: 80, killMs: 80 })).rejects.toThrow(
      /could not be verified within the stop bounds/,
    );
    expect(kills).toEqual([]);
  });

  it('forgets a remembered identity whose pid has left the process list, so a reused unreadable pid is ignored', () => {
    const proc = new RecordedProc();
    proc.add(4301, { ppid: 1 });
    const io = linuxIo(proc, recordedKill().kill);
    expect(io.survey(MATCH, []).records.map((record) => record.pid)).toEqual([4301]);
    proc.entries.get(4301)!.present = false;
    io.survey(MATCH, []);
    // An unrelated process takes the pid and cannot be read.
    proc.add(4301, { ppid: 1, token: null, statusFails: true });
    expect(io.survey(MATCH, [])).toEqual({ records: [], unknown: 0 });
  });

  it('keeps a remembered identity unknown while it is still listed and unreadable', () => {
    const proc = new RecordedProc();
    proc.add(4302, { ppid: 1 });
    const io = linuxIo(proc, recordedKill().kill);
    io.survey(MATCH, []);
    proc.entries.get(4302)!.environFails = true;
    expect(io.survey(MATCH, [])).toEqual({ records: [], unknown: 1 });
  });
});

describe('hook budgets are registered in the suite files', () => {
  it('the host lifecycle suite tears down with the suite budget', () => {
    const source = readFileSync(new URL('./owned-processes.test.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/afterAll\(async \(\) => \{[\s\S]*?\n\}, SUITE_TEARDOWN_TIMEOUT_MS\);/);
  });

  it('the startup suite stops each test within the hook budget and tears down within the suite budget', () => {
    const source = readFileSync(new URL('./startup-guard.test.ts', import.meta.url), 'utf8');
    expect(source).toMatch(
      /afterEach\(async \([^)]*\) => \{[\s\S]*?stopAllOwned\([\s\S]*?\n\}, TEARDOWN_HOOK_TIMEOUT_MS\);/,
    );
    expect(source).toMatch(/afterAll\(async \(\) => \{[\s\S]*?\n\}, SUITE_TEARDOWN_TIMEOUT_MS\);/);
  });
});

describe('an unreadable owned process is unknown, not gone', () => {
  it('keeps waiting while the leader is unreadable, then signals a child it spawns when it dies', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.procs.get(LEADER)!.unreadableSurveys = 3;
    table.onDeliver = (pid, signal, t) => {
      if (pid === LEADER && signal === 'SIGTERM') {
        // The leader forks as it receives SIGTERM, before it exits.
        t.add({ pid: 2050, gracefulScans: 1 });
      }
    };
    await stopOwned(launch, { io: table, graceMs: 2_000, killMs: 1_000 });
    expect(
      table.signalsTo(2050),
      'the child of a leader that was unreadable at first was not signalled',
    ).toEqual(['SIGTERM']);
    expect(table.procs.has(2050)).toBe(false);
  });

  it('fails with a verification message, not a silent success, when a process stays unreadable', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.procs.get(LEADER)!.unreadableSurveys = 1_000_000;
    const error = await rejectionOf(stopOwned(launch, { io: table, graceMs: 80, killMs: 80 }));
    expect(error.message).toMatch(/could not be verified after SIGKILL|could not be read/);
    expect(error.message).not.toContain(TOKEN);
  });
});

describe('group fallback without /proc', () => {
  it('signals a group only while its leader is alive', () => {
    const leader = { child: { pid: 101, exitCode: null, signalCode: null }, token: TOKEN };
    const kills: Array<[number, NodeJS.Signals]> = [];
    const rows = ['101 101 Ss sh', '102 101 S node', '300 300 S unrelated'].join('\n');
    const io = groupIo(
      () => [leader],
      () => rows,
      (group, signal) => {
        kills.push([group, signal]);
      },
    );
    const { records } = io.survey((token) => token === TOKEN, []);
    expect(records.map((r) => r.pid).sort()).toEqual([101, 102]);
    for (const record of records) {
      io.deliver(record, 'SIGTERM');
    }
    expect(kills).toEqual([
      [-101, 'SIGTERM'],
      [-101, 'SIGTERM'],
    ]);
    expect(kills.some(([target]) => target === -300)).toBe(false);
  });

  it('never signals members of a group whose leader has exited, even when the number still matches', async () => {
    const exited = {
      child: { pid: 101, exitCode: 0 as number | null, signalCode: null },
      token: TOKEN,
    };
    const kills: Array<[number, NodeJS.Signals]> = [];
    const io = groupIo(
      () => [exited],
      () => '101 101 S sh\n102 101 S node',
      (group, signal) => {
        kills.push([group, signal]);
      },
    );
    expect(io.survey((token) => token === TOKEN, []).records).toEqual([]);
    expect(io.identity(102)).toBeUndefined();
    await stopOwned(
      {
        child: exited.child as unknown as ChildProcess,
        exit: Promise.resolve(0),
        token: TOKEN,
        output: () => '',
      },
      { io, ...FAST },
    );
    expect(kills).toEqual([]);
  });
});

describe('group signalling tolerates a group that has already gone', () => {
  it('counts a group that has already gone as signalled, and raises any other signal error', () => {
    const leader = { child: { pid: 101, exitCode: null, signalCode: null }, token: TOKEN };
    const gone = groupIo(
      () => [leader],
      () => '101 101 S sh',
      () => {
        throw Object.assign(new Error('no such group'), { code: 'ESRCH' });
      },
    );
    const denied = groupIo(
      () => [leader],
      () => '101 101 S sh',
      () => {
        throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
      },
    );
    const record = gone.survey((token) => token === TOKEN, []).records[0];
    expect(record).toBeDefined();
    expect(() => gone.deliver(record!, 'SIGTERM')).not.toThrow();
    expect(() => denied.deliver(record!, 'SIGTERM')).toThrow('operation not permitted');
  });
});

describe('diagnostics never signal and never show argv or environment', () => {
  it('keeps only absolute link paths, so pseudo-links cannot match a fixture', () => {
    expect(
      linkPaths(['socket:[12]', 'pipe:[3]', 'anon_inode:[eventfd]', '/root/a (deleted)']),
    ).toEqual(['/root/a']);
  });

  it('lists owned and unowned holders under the fixture by pid, state and name, and signals nothing', () => {
    const root = process.cwd();
    const table = new FakeTable();
    table.add({ pid: 3001, token: undefined, paths: [`${root}/child`], comm: 'shell' });
    table.add({ pid: 3002, token: undefined, paths: ['/elsewhere'], comm: 'other' });
    table.add({ pid: 3003, token: undefined, paths: ['socket:[9]'], comm: 'sock' });
    table.add({ pid: 3004, token: OTHER_TOKEN, paths: [root], comm: 'node', state: 'S' });
    const lines = diagnoseFixture(root, table);
    expect(
      lines.some((l) => l.startsWith('pid 3001 NOT owned, left untouched state S shell')),
    ).toBe(true);
    expect(lines.some((l) => l.startsWith('pid 3004 NOT owned'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/pid 3002|pid 3003/);
    expect(lines.join('\n')).not.toContain(OTHER_TOKEN);
    expect(table.deliveries).toEqual([]);
  });
});

describe('fixture removal refuses before deleting, and names the holders', () => {
  it('refuses a directory without the expected prefix, lists holders, and deletes nothing', () => {
    const table = new FakeTable();
    // The current directory is a real directory that must survive: the prefix check refuses before any deletion.
    const dir = process.cwd();
    table.add({ pid: 4001, token: undefined, paths: [dir], comm: 'holder' });
    expect(() => removeFixtureDiagnosed(dir, path.dirname(dir), 'no-such-prefix-', table)).toThrow(
      /fixture removal failed: refusing to remove .*unexpected name[\s\S]*pid 4001 NOT owned/,
    );
    expect(existsSync(path.join(dir, 'package.json'))).toBe(true);
  });
});

describe('suite teardown ordering', () => {
  it('keeps every fixture and the original survivor error when the sweep fails', async () => {
    const survivor = new Error('owned processes still running after SIGKILL: pid 9 state S node');
    const removed: string[] = [];
    let checked = false;
    const error = (await rejectionOf(
      teardownSuite({
        sweep: () => Promise.reject(survivor),
        check: () => {
          checked = true;
        },
        removals: [() => removed.push('fixture'), () => removed.push('tmp')],
      }),
    )) as AggregateError;
    expect(removed, 'a fixture was removed after a failed sweep').toEqual([]);
    expect(checked, 'the environment check was skipped').toBe(true);
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors[0]).toBe(survivor);
    expect(error.errors[1]).toBeInstanceOf(Error);
  });

  it('runs the removals and the environment check after a clean sweep, and keeps a check failure', async () => {
    const removed: string[] = [];
    const checkError = new Error('env changed');
    const error = await rejectionOf(
      teardownSuite({
        sweep: async () => undefined,
        check: () => {
          throw checkError;
        },
        removals: [() => removed.push('fixture'), () => removed.push('tmp')],
      }),
    );
    expect(removed).toEqual(['fixture', 'tmp']);
    expect(error).toBe(checkError);
  });

  it('attempts every removal independently and keeps each failure', async () => {
    const first = new Error('fixture busy');
    const removed: string[] = [];
    const error = (await rejectionOf(
      teardownSuite({
        sweep: async () => undefined,
        check: () => undefined,
        removals: [
          () => {
            throw first;
          },
          () => removed.push('tmp'),
        ],
      }),
    )) as AggregateError;
    expect(removed).toEqual(['tmp']);
    expect(error).toBe(first);
  });

  it('resolves when everything succeeds', async () => {
    await expect(
      teardownSuite({
        sweep: async () => undefined,
        check: () => undefined,
        removals: [() => undefined],
      }),
    ).resolves.toBeUndefined();
  });
});

describe('hook budgets and propagation', () => {
  it('gives the teardown hooks more time than the worst bounded stop', () => {
    expect(TEARDOWN_HOOK_TIMEOUT_MS).toBeGreaterThanOrEqual(2 * worstCaseStopMs());
    expect(SUITE_TEARDOWN_TIMEOUT_MS).toBeGreaterThanOrEqual(worstCaseStopMs() + 60_000);
  });

  it('reports every survivor of several launches concurrently, within one launch’s bound', async () => {
    const table = new FakeTable();
    const launches = [1100, 1200, 1300].map((leader) => {
      const launch = fakeLaunch(table, leader, `controlled-run:${leader}`);
      table.add({
        pid: leader + 1,
        token: `controlled-run:${leader}`,
        ignores: new Set(['SIGTERM', 'SIGKILL']),
      });
      return launch;
    });
    // The leaders ignore nothing, so they exit on SIGTERM; the members never do.
    const started = Date.now();
    const { stopped, errors } = await stopAllOwned(launches, {
      io: table,
      graceMs: 100,
      killMs: 100,
    });
    const elapsed = Date.now() - started;
    expect(stopped).toEqual([]);
    expect(errors).toHaveLength(3);
    for (const error of errors) {
      expect((error as Error).message).toMatch(/still running after SIGKILL/);
    }
    expect(elapsed, 'the launches were stopped one after another').toBeLessThan(450);
  });

  it('keeps stopped launches separate from failed ones', async () => {
    const table = new FakeTable();
    const good = fakeLaunch(table, 1500, 'controlled-run:1500');
    const bad = fakeLaunch(table, 1600, 'controlled-run:1600');
    table.add({
      pid: 1601,
      token: 'controlled-run:1600',
      ignores: new Set(['SIGTERM', 'SIGKILL']),
    });
    const result = await stopAllOwned([good, bad], { io: table, graceMs: 100, killMs: 100 });
    expect(result.stopped).toEqual([good]);
    expect(result.errors).toHaveLength(1);
  });
});
