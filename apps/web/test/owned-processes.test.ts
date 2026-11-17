import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  diagnoseFixture,
  isInside,
  isWithin,
  launchOwned,
  linuxIo,
  OWNER_ENV,
  removeOwnedFixture,
  SUITE_TEARDOWN_TIMEOUT_MS,
  stopOwned,
  sweepOwned,
  type OwnedLaunch,
} from './support/owned-processes';

// Synthetic regressions for the owned-process lifecycle. They use no Next server: each process is
// a small Node script in a temp directory this file creates. Assertions check ground truth (flag
// files written by the scripts, process state read from ps), not the helper's own bookkeeping.

const TEMP_PREFIX = 'ctr-owned-test-';
const TIMEOUT_MS = 30_000;

// A process that writes a new direct child of its fixture once per millisecond. On SIGTERM it
// keeps writing for `delay` ms, then writes its flag and exits. With `ignore`, SIGTERM does nothing.
const WRITER_SCRIPT = `
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const [fixture, flag, ready, delay, mode] = process.argv.slice(2);
let n = 0;
const writer = setInterval(() => {
  try { writeFileSync(path.join(fixture, 'late-' + n++ + '.tmp'), 'x'); } catch { /* fixture removed */ }
}, 1);
const finish = () => { clearInterval(writer); writeFileSync(flag, 'stopped'); process.exit(0); };
if (mode === 'ignore') process.on('SIGTERM', () => {});
else process.on('SIGTERM', () => setTimeout(finish, Number(delay)));
writeFileSync(ready, 'ready');
setInterval(() => {}, 1000);
`;

// Starts a detached grandchild (as Next's telemetry flusher does) and records its pid.
const DETACHED_SCRIPT = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
child.unref();
writeFileSync(process.argv[2], String(child.pid) + '\\n');
setInterval(() => {}, 1000);
`;

// On SIGTERM, starts a plain child (default signal handling) and records its pid, then exits.
// The child is therefore created during shutdown, after the first signal was sent.
const SPAWN_ON_TERM_SCRIPT = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const [pidFile, ready] = process.argv.slice(2);
process.on('SIGTERM', () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(pidFile, String(child.pid));
  process.exit(0);
});
writeFileSync(ready, 'ready');
setInterval(() => {}, 1000);
`;

let base = '';
let writerPath = '';
let detachedPath = '';
let spawnOnTermPath = '';
const strays: ChildProcess[] = [];

const env = (): NodeJS.ProcessEnv => ({ NODE_ENV: 'test', PATH: process.env['PATH'] ?? '' });

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('condition not met within 10 s');
    }
    await sleep(20);
  }
}

/** A newline terminates the PID publication; a partial positive number is not ready. */
function readCompletePid(file: string): number | undefined {
  let content: string;
  try {
    content = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  if (!/^[1-9][0-9]*\n$/.test(content)) return undefined;
  const pid = Number(content.slice(0, -1));
  return Number.isSafeInteger(pid) && pid <= 2_147_483_647 ? pid : undefined;
}

/** A process is running unless ps reports no row or a zombie state. */
function isRunning(pid: number): boolean {
  try {
    const state = execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], {
      encoding: 'utf8',
    }).trim();
    return state !== '' && !state.startsWith('Z');
  } catch {
    return false;
  }
}

function mkdirUnder(name: string): string {
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writerArgs(fixture: string, label: string, delay: number, mode: string): string[] {
  return [
    writerPath,
    fixture,
    path.join(base, `${label}.flag`),
    path.join(base, `${label}.ready`),
    String(delay),
    mode,
  ];
}

/** Starts the writer directly (no shell), so the launched leader is the writer itself. */
function startWriter(label: string, fixture: string, delay: number, mode = 'handle'): OwnedLaunch {
  const launch = launchOwned([process.execPath, ...writerArgs(fixture, label, delay, mode)], {
    cwd: base,
    env: env(),
  });
  return launch;
}

beforeAll(() => {
  base = mkdtempSync(path.join(tmpdir(), TEMP_PREFIX));
  writerPath = path.join(base, 'shared-writer.mjs');
  detachedPath = path.join(base, 'detached.mjs');
  spawnOnTermPath = path.join(base, 'spawn-on-term.mjs');
  writeFileSync(writerPath, WRITER_SCRIPT);
  writeFileSync(detachedPath, DETACHED_SCRIPT);
  writeFileSync(spawnOnTermPath, SPAWN_ON_TERM_SCRIPT);
});

afterAll(async () => {
  for (const stray of strays) {
    stray.kill('SIGKILL');
  }
  await sweepOwned();
  removeOwnedFixture(base, tmpdir(), TEMP_PREFIX);
}, SUITE_TEARDOWN_TIMEOUT_MS);

// These use /proc, so they run on Linux only. Elsewhere the group fallback has no
// per-process identity to test against, and the containment checks below still run.
const IS_LINUX = process.platform === 'linux';

describe('PID handoff', () => {
  it('waits for a complete positive PID, not an empty or partial numeric write', () => {
    const file = path.join(base, 'partial.pid');
    expect(readCompletePid(file)).toBeUndefined();
    writeFileSync(file, '');
    expect(readCompletePid(file)).toBeUndefined();
    writeFileSync(file, '12');
    expect(readCompletePid(file)).toBeUndefined();
    writeFileSync(file, '12345\n');
    expect(readCompletePid(file)).toBe(12345);
    for (const invalid of ['0\n', '-1\n', '12x\n', '2147483648\n']) {
      writeFileSync(file, invalid);
      expect(readCompletePid(file)).toBeUndefined();
    }
  });
});

describe.skipIf(!IS_LINUX)('owned process lifecycle', () => {
  it(
    'waits for a delayed-termination writer before returning',
    async () => {
      const fixture = mkdirUnder('fixture-delayed');
      // The writer is launched via sh, so the leader is the shell, as in the package scripts.
      const launch = launchOwned(
        [
          'sh',
          '-c',
          `${process.execPath} ${writerArgs(fixture, 'delayed', 800, 'handle').map(quote).join(' ')}`,
        ],
        { cwd: base, env: env() },
      );
      await waitFor(() => existsSync(path.join(base, 'delayed.ready')));
      await stopOwned(launch);
      expect(
        existsSync(path.join(base, 'delayed.flag')),
        'writer had not finished when stop returned',
      ).toBe(true);
      expect(() => removeOwnedFixture(fixture, base, 'fixture-')).not.toThrow();
      expect(existsSync(fixture)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    'waits for writers still running after the group leader has exited first',
    async () => {
      const fixture = mkdirUnder('fixture-leader-first');
      const launch = launchOwned(
        [
          'sh',
          '-c',
          `${process.execPath} ${writerArgs(fixture, 'leader-first', 800, 'handle').map(quote).join(' ')} & exit 0`,
        ],
        { cwd: base, env: env() },
      );
      expect(await launch.exit).toBe(0);
      await waitFor(() => existsSync(path.join(base, 'leader-first.ready')));
      await stopOwned(launch);
      expect(
        existsSync(path.join(base, 'leader-first.flag')),
        'writer had not finished when stop returned',
      ).toBe(true);
      expect(() => removeOwnedFixture(fixture, base, 'fixture-')).not.toThrow();
    },
    TIMEOUT_MS,
  );

  it(
    'escalates to SIGKILL within the configured bound when SIGTERM is ignored',
    async () => {
      const fixture = mkdirUnder('fixture-escalate');
      const launch = startWriter('escalate', fixture, 0, 'ignore');
      await waitFor(() => existsSync(path.join(base, 'escalate.ready')));
      const started = Date.now();
      await stopOwned(launch, { graceMs: 300, killMs: 2_000 });
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(isRunning(launch.child.pid ?? -1)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    'fails with bounded diagnostics, without the owner token, when survivors cannot be signalled',
    async () => {
      const fixture = mkdirUnder('fixture-survivor');
      const launch = startWriter('survivor', fixture, 0);
      await waitFor(() => existsSync(path.join(base, 'survivor.ready')));
      const pid = launch.child.pid ?? -1;
      const started = Date.now();
      let message = '';
      try {
        await stopOwned(launch, {
          graceMs: 200,
          killMs: 200,
          io: { ...linuxIo(), deliver: () => {} },
        });
      } catch (error) {
        message = (error as Error).message;
      } finally {
        // The process may already be gone (or killed by the code under test): cleanup must not mask the assertions.
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
        await launch.exit;
      }
      expect(message).toMatch(/still running after SIGKILL/);
      expect(message).toContain(`pid ${pid}`);
      expect(message).not.toContain(launch.token);
      expect(message).not.toContain(OWNER_ENV);
      expect(Date.now() - started).toBeLessThan(3_000);
    },
    TIMEOUT_MS,
  );

  it(
    'signals a child created during shutdown promptly, not only at the escalation bound',
    async () => {
      const ready = path.join(base, 'late.ready');
      const pidFile = path.join(base, 'late.pid');
      const launch = launchOwned([process.execPath, spawnOnTermPath, pidFile, ready], {
        cwd: base,
        env: env(),
      });
      await waitFor(() => existsSync(ready));
      const started = Date.now();
      await stopOwned(launch, { graceMs: 3_000, killMs: 3_000 });
      expect(Date.now() - started, 'the late child waited for the escalation bound').toBeLessThan(
        2_000,
      );
      expect(isRunning(Number(readFileSync(pidFile, 'utf8'))), 'the late child survived').toBe(
        false,
      );
    },
    TIMEOUT_MS,
  );

  it(
    'stops a detached grandchild that inherited the owner token',
    async () => {
      const launch = launchOwned(
        [process.execPath, detachedPath, path.join(base, 'detached.pid')],
        {
          cwd: base,
          env: env(),
        },
      );
      const pidFile = path.join(base, 'detached.pid');
      let grandchild: number | undefined;
      await waitFor(() => {
        grandchild = readCompletePid(pidFile);
        return grandchild !== undefined;
      });
      if (grandchild === undefined) throw new Error('detached PID handoff unavailable');
      try {
        expect(isRunning(grandchild)).toBe(true);
        await stopOwned(launch);
        expect(isRunning(grandchild), 'detached grandchild survived its owner').toBe(false);
      } finally {
        if (isRunning(grandchild)) {
          process.kill(grandchild, 'SIGKILL');
        }
      }
    },
    TIMEOUT_MS,
  );
});

describe.skipIf(!IS_LINUX)('unrelated-process preservation', () => {
  it(
    'leaves an unowned process under the fixture running and reports it',
    async () => {
      const fixture = mkdirUnder('fixture-unowned');
      const stray = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        cwd: fixture,
        env: env(),
        stdio: 'ignore',
      });
      strays.push(stray);
      await waitFor(() => stray.pid !== undefined && isRunning(stray.pid));
      const pid = stray.pid ?? -1;
      const report = await sweepOwned({ fixtureRoots: [fixture] });
      expect(isRunning(pid), 'an unowned process was signalled').toBe(true);
      expect(report.join('\n')).toContain(`pid ${pid} NOT owned`);
      expect(diagnoseFixture(fixture).join('\n')).toContain(`pid ${pid} NOT owned`);
    },
    TIMEOUT_MS,
  );

  it(
    'leaves a process carrying another run token running',
    async () => {
      const fixture = mkdirUnder('fixture-foreign');
      const foreign = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        cwd: fixture,
        env: { ...env(), [OWNER_ENV]: '00000000-0000-4000-8000-000000000000:1' },
        stdio: 'ignore',
      });
      strays.push(foreign);
      await waitFor(() => foreign.pid !== undefined && isRunning(foreign.pid));
      await sweepOwned({ fixtureRoots: [fixture] });
      expect(isRunning(foreign.pid ?? -1), 'a foreign-token process was signalled').toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    'stopping one launch leaves a sibling launch running',
    async () => {
      const finished = launchOwned([process.execPath, '-e', 'setTimeout(() => {}, 200)'], {
        cwd: base,
        env: env(),
      });
      const sibling = launchOwned([process.execPath, '-e', 'setInterval(() => {}, 1000)'], {
        cwd: base,
        env: env(),
      });
      try {
        await stopOwned(finished);
        expect(isRunning(sibling.child.pid ?? -1), 'a sibling launch was signalled').toBe(true);
      } finally {
        await stopOwned(sibling);
      }
    },
    TIMEOUT_MS,
  );
});

describe('launch failures', () => {
  it('a launch whose binary cannot be spawned does not hang its stop', async () => {
    const launch = launchOwned(['/nonexistent/ctr-binary-1049'], { cwd: base, env: env() });
    const started = Date.now();
    await stopOwned(launch);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(launch.output()).toContain('spawn failed');
  });
});

describe('exact path and symlink containment', () => {
  it('compares whole path components, never string prefixes', () => {
    expect(isInside('/x/fix-probe0', '/x/fix')).toBe(false);
    expect(isInside('/x/fix', '/x/fix')).toBe(false);
    expect(isInside('/x/fix/a/b', '/x/fix')).toBe(true);
    expect(isInside('/x/fix/../other', '/x/fix')).toBe(false);
    expect(isInside('/x/fix/..fix/a', '/x/fix')).toBe(true);
    // Diagnostics count the fixture root itself (a process whose cwd is the fixture) but not siblings.
    expect(isWithin('/x/fix', '/x/fix')).toBe(true);
    expect(isWithin('/x/fix-probe0', '/x/fix')).toBe(false);
  });

  it('refuses a symbolic link in place of the fixture and leaves its target intact', () => {
    const outside = mkdirUnder('outside-target');
    writeFileSync(path.join(outside, 'sentinel.txt'), 'keep');
    const root = mkdirUnder('root-link');
    symlinkSync(outside, path.join(root, 'fixture-link'));
    expect(() => removeOwnedFixture(path.join(root, 'fixture-link'), root, 'fixture-')).toThrow(
      /not a real directory/,
    );
    expect(readFileSync(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('keep');
  });

  it('refuses a fixture that is not directly inside the expected root', () => {
    const root = mkdirUnder('root-direct');
    const nested = path.join(mkdirUnder('other'), 'fixture-nested');
    mkdirSync(nested);
    expect(() => removeOwnedFixture(nested, root, 'fixture-')).toThrow(/not directly inside/);
    expect(existsSync(nested)).toBe(true);
  });

  it('refuses a directory whose name lacks the expected prefix', () => {
    const root = mkdirUnder('root-name');
    const named = path.join(root, 'unrelated');
    mkdirSync(named);
    expect(() => removeOwnedFixture(named, root, 'fixture-')).toThrow(/unexpected name/);
    expect(existsSync(named)).toBe(true);
  });

  it('removes a fixture without following a symbolic link inside it', () => {
    const outside = mkdirUnder('outside-inner');
    writeFileSync(path.join(outside, 'sentinel.txt'), 'keep');
    const fixture = mkdirUnder('fixture-inner');
    symlinkSync(outside, path.join(fixture, 'node_modules'));
    removeOwnedFixture(fixture, base, 'fixture-');
    expect(existsSync(fixture)).toBe(false);
    expect(readFileSync(path.join(outside, 'sentinel.txt'), 'utf8')).toBe('keep');
  });
});

/** Single-quotes one argument for the shell. */
function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
