import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  diagnoseFixture,
  groupIo,
  linkPaths,
  removeFixtureDiagnosed,
  type OwnedLaunch,
  type OwnedRecord,
  type ProcIo,
  type Survey,
  stopAllOwned,
  stopOwned,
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

  survey(match: (token: string) => boolean, leaders: readonly number[] = []): Survey {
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
        if (leaders.includes(proc.pid)) {
          unknown += 1;
        }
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

describe('an unreadable process that is not ours does not hold up a stop', () => {
  it('ignores an unrelated unreadable same-user process and signals nothing to it', async () => {
    const table = new FakeTable();
    const launch = fakeLaunch(table);
    table.add({ pid: 5000, token: undefined, unreadableSurveys: 1_000_000 });
    const started = Date.now();
    await stopOwned(launch, { io: table, ...FAST });
    expect(Date.now() - started, 'the stop waited on an unrelated process').toBeLessThan(1_000);
    expect(table.signalsTo(5000)).toEqual([]);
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
      [101, 'SIGTERM'],
      [101, 'SIGTERM'],
    ]);
    expect(kills.some(([group]) => group === 300)).toBe(false);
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
