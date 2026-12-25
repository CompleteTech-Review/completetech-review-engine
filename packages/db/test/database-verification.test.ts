import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import OwnedTimingReporter, { parseTimingLine } from './support/owned-timing-reporter.js';
import { ProcessEvidence } from './support/disposable-postgres.js';
import { ownerPhaseScript } from './support/database-verification-owner-phase.js';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertTemporarySocketRoot,
  BoundedLog,
  clusterRoots,
  DATABASE_VERIFICATION_PHASES,
  deepestSocketPath,
  GATE_SOCKET_NESTING,
  HEAD_BYTES,
  LAUNCHER_TEST_PREFIX,
  inheritedSecrets,
  PARTIAL_LINE_BYTES,
  parseVerificationArguments,
  PHASE_SOCKET_NESTING,
  PHASE_TIMEOUT_MS,
  pruneArchive,
  quotaFromMountinfo,
  runDatabaseVerification,
  storageFailure,
  TAIL_BYTES,
  validateVerificationShard,
  verificationPhases,
  type OwnedCluster,
  type VerificationPhase,
} from './support/database-verification.js';

const PASSWORD = 'f'.repeat(64);
const node = (code: string): string[] => ['-e', code];
const ample = async () => ({
  filesystemAvailableBytes: 2 ** 40,
  filesystemAvailableInodes: 10 ** 7,
  userQuota: 'not-enabled' as const,
});
const alive = (pid: number) => existsSync(`/proc/${pid}`);

async function waitFor(condition: () => boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not reached');
    await new Promise((done) => setTimeout(done, 50));
  }
}

let parent: string;
let archive: string;
let closes: number;
let roots: string[];
beforeEach(() => {
  // Keep the parent short: socket path bounds apply to fake runs too.
  parent = mkdtempSync(join(tmpdir(), LAUNCHER_TEST_PREFIX));
  archive = join(parent, 'archive');
  closes = 0;
  roots = [];
  // Unrelated artifacts beside the owned roots must survive every outcome.
  mkdirSync(join(parent, 'ctrpg-unrelated'));
  writeFileSync(join(parent, 'ctrpg-unrelated', 'data'), 'keep');
});
afterEach(() => {
  expect(readFileSync(join(parent, 'ctrpg-unrelated', 'data'), 'utf8')).toBe('keep');
  rmSync(parent, { recursive: true, force: true });
});

function fakeStart(dispose = true) {
  return async (temporary: string): Promise<OwnedCluster> => {
    const root = join(temporary, 'ctrpg-fake');
    roots.push(root);
    await mkdir(join(root, 'data'), { recursive: true });
    writeFileSync(join(root, 'data', 'PG_VERSION'), '16');
    return {
      connection: { user: 'ctr_admin', password: PASSWORD, host: join(root, 'socket'), port: 5432 },
      processes: { supervisorPid: 1, watchdogPid: 2, serverPid: 3 },
      close: async () => {
        closes++;
        if (dispose) await rm(root, { recursive: true });
      },
    };
  };
}

function run(phases: VerificationPhase[], extra: Record<string, unknown> = {}, dispose = true) {
  return runDatabaseVerification(
    { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive, ...extra },
    { phases, start: fakeStart(dispose), capacity: ample },
  );
}

function result(path: string) {
  return JSON.parse(readFileSync(join(path, 'result.json'), 'utf8')) as {
    passed: boolean;
    failureCategory?: string;
    dataRetention: string;
    phases: { name: string; passed: boolean }[];
  };
}

function onlyRun(previous?: string): string {
  const runs = readdirSync(archive).filter(
    (name) => name.startsWith('run-') && join(archive, name) !== previous,
  );
  expect(runs).toHaveLength(1);
  return join(archive, runs[0] ?? '');
}

describe('owned database verification launcher', () => {
  it('passes required flags, redacts credentials and removes the owned root', async () => {
    const evidence = await run([
      {
        name: 'probe',
        args: node(
          'console.log([process.env.DB_TESTS_REQUIRED, process.env.CTR_FIXTURE_TESTS, process.env.TMPDIR, process.env.DATABASE_URL].join(" ")); console.error("pw=" + decodeURIComponent(new URL(process.env.DATABASE_URL).password)); console.log("PGHOST=" + process.env.PGHOST);',
        ),
        expectedOutput: /^1 1 /,
      },
    ]);
    const log = readFileSync(join(evidence, 'probe.log'), 'utf8');
    expect(log).toMatch(/^1 1 \/.*ctrverify-[A-Za-z0-9]{6} \[redacted\]$/m);
    expect(log).toContain('pw=[redacted]');
    expect(log).toContain('PGHOST=undefined');
    expect(log).not.toContain(PASSWORD);
    expect(result(evidence)).toMatchObject({ passed: true, dataRetention: 'owned data removed' });
    expect(closes).toBe(1);
    expect(existsSync(roots[0] ?? '')).toBe(false);
    expect(readdirSync(parent).filter((name) => name.startsWith('ctrverify-'))).toEqual([]);
  });

  it('stops at the first failed phase, closes the cluster and reports truthfully', async () => {
    await expect(
      run([
        { name: 'fails', args: node('process.exit(3)') },
        { name: 'never', args: node('require("fs").writeFileSync("never-ran", "")') },
      ]),
    ).rejects.toThrow(/database verification failed \(phase-failed\); bounded evidence: /);
    const evidence = onlyRun();
    expect(result(evidence)).toMatchObject({
      passed: false,
      failureCategory: 'phase-failed',
      phases: [{ name: 'fails', passed: false }],
    });
    expect(JSON.parse(readFileSync(join(evidence, 'fails.json'), 'utf8'))).toMatchObject({
      code: 3,
    });
    expect(existsSync(join(process.cwd(), 'never-ran'))).toBe(false);
    expect(closes).toBe(1);
    expect(existsSync(roots[0] ?? '')).toBe(false);
  });

  it.each([
    [
      'console.error("initdb: could not write: Disk quota exceeded"); process.exit(1)',
      'user-quota-exhausted',
    ],
    [
      'console.error("ENOSPC: no space left on device"); process.exit(1)',
      'filesystem-space-exhausted',
    ],
    ['console.log("billing fixtures loaded")', 'expected-output-missing'],
    ['console.error("rows inserted")', 'expected-output-missing'],
    ['process.exit(2)', 'phase-failed'],
  ])('classifies phase failure %#', async (code, category) => {
    const expectedOutput = category === 'expected-output-missing' ? /rows inserted/ : undefined;
    await expect(
      run([{ name: 'phase', args: node(code), ...(expectedOutput ? { expectedOutput } : {}) }]),
    ).rejects.toThrow(`(${category})`);
    expect(closes).toBe(1);
  });

  it('keeps stdout outcome evidence even when the archive omits that line', async () => {
    const evidence = await run([
      {
        name: 'fixtures',
        args: node(
          'const block = ("fixture progress ".repeat(40) + "\\n").repeat(160); process.stdout.write(block + "rows inserted\\n" + block);',
        ),
        expectedOutput: /rows inserted/,
      },
    ]);
    expect(result(evidence).passed).toBe(true);
    expect(readFileSync(join(evidence, 'fixtures.log'), 'utf8')).not.toContain('rows inserted');
  });

  it('fails a phase whose script does not exist', async () => {
    await expect(run([{ name: 'missing', args: ['/nonexistent/script.js'] }])).rejects.toThrow(
      /phase-failed/,
    );
    expect(closes).toBe(1);
  });

  it('cancels a phase that ignores SIGTERM without touching unrelated processes', async () => {
    const unrelated = spawn(process.execPath, node('setInterval(() => {}, 1000)'), {
      stdio: 'ignore',
    });
    try {
      const cancellation = new AbortController();
      const pidFile = join(parent, 'phase.pid');
      const pending = run(
        [
          {
            name: 'stuck',
            // The pid-file path reaches the fixed script as an argument, never as code.
            args: [
              ...node(
                'process.on("SIGTERM", () => {}); require("fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);',
              ),
              '--',
              pidFile,
            ],
          },
        ],
        { signal: cancellation.signal, killGraceMs: 200 },
      );
      await waitFor(() => existsSync(pidFile));
      const pid = Number(readFileSync(pidFile, 'utf8'));
      cancellation.abort();
      await expect(pending).rejects.toThrow(/\(cancelled\)/);
      expect(alive(pid)).toBe(false);
      expect(JSON.parse(readFileSync(join(onlyRun(), 'stuck.json'), 'utf8'))).toMatchObject({
        signal: 'SIGKILL',
        stopReason: 'cancelled',
      });
      expect(alive(unrelated.pid ?? 0)).toBe(true);
      expect(closes).toBe(1);
      expect(existsSync(roots[0] ?? '')).toBe(false);
    } finally {
      unrelated.kill();
    }
  });

  it('cancels before startup without creating a cluster', async () => {
    const cancellation = new AbortController();
    cancellation.abort();
    await expect(run([], { signal: cancellation.signal })).rejects.toThrow(/\(cancelled\)/);
    expect(roots).toEqual([]);
  });

  it('enforces the phase deadline', async () => {
    await expect(
      run([{ name: 'slow', args: node('setInterval(() => {}, 1000)') }], { phaseTimeoutMs: 300 }),
    ).rejects.toThrow(/\(timeout\)/);
    expect(closes).toBe(1);
  });

  it('never deletes a cluster root whose disposal was not confirmed', async () => {
    await expect(run([], { cleanupWaitMs: 200 }, false)).rejects.toThrow(
      /cluster-data-not-disposed/,
    );
    const root = roots[0] ?? '';
    expect(readFileSync(join(root, 'data', 'PG_VERSION'), 'utf8')).toBe('16');
    const unresolved = onlyRun();
    expect(result(unresolved)).toMatchObject({
      dataRetention: 'cluster disposal not confirmed',
      retainedTemporary: join(root, '..'),
    });
    const evidence = await run([], { keepRuns: 1 });
    expect(result(evidence).passed).toBe(true);
    expect(existsSync(join(unresolved, 'result.json'))).toBe(true);
  });

  it('records unconfirmed cleanup without replacing a phase failure', async () => {
    await expect(
      run([{ name: 'probe', args: node('process.exit(3)') }], { cleanupWaitMs: 0 }, false),
    ).rejects.toMatchObject({ category: 'phase-failed' });
    expect(result(onlyRun())).toMatchObject({
      failureCategory: 'phase-failed',
      cleanupFailureCategory: 'cluster-data-not-disposed',
      retainedTemporary: join(roots[0] ?? '', '..'),
    });
  });

  it('retains startup evidence when fixture teardown is unconfirmed', async () => {
    const fixtureEvidence = new ProcessEvidence([]);
    fixtureEvidence.event('ipc');
    const startupError = Object.assign(new Error('fixture startup failed'), {
      cleanup: { evidence: fixtureEvidence },
    });
    await expect(
      runDatabaseVerification(
        { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive },
        {
          phases: [],
          capacity: ample,
          start: () => Promise.reject(startupError),
        },
      ),
    ).rejects.toMatchObject({ category: 'startup-failed' });
    expect(result(onlyRun())).toMatchObject({
      cleanupFailureCategory: 'startup-cleanup-unconfirmed',
      startupCleanup: { supervisorExit: false, stderrClosed: false, ipcClosed: true },
      dataRetention: 'cluster disposal not confirmed',
    });
  });

  it('keeps a phase failure if result evidence cannot be written', async () => {
    const previous = await run([]);
    await expect(
      runDatabaseVerification(
        { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive, keepRuns: 1 },
        {
          phases: [{ name: 'probe', args: node('process.exit(3)') }],
          capacity: ample,
          start: async (temporary) => {
            mkdirSync(join(onlyRun(previous), 'result.json'));
            return fakeStart()(temporary);
          },
        },
      ),
    ).rejects.toMatchObject({
      category: 'phase-failed',
      message: expect.stringContaining('bounded evidence incomplete'),
    });
    expect(result(previous).passed).toBe(true);
  });

  it.each([
    ['log', 3, 'phase-failed'],
    ['json', 3, 'phase-failed'],
    ['log', 0, 'phase-evidence-failed'],
  ])(
    'records the phase outcome when its %s evidence cannot be written',
    async (artifact, code, category) => {
      await expect(
        runDatabaseVerification(
          { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive },
          {
            phases: [{ name: 'probe', args: node(`process.exit(${code})`) }],
            capacity: ample,
            start: async (temporary) => {
              mkdirSync(join(onlyRun(), `probe.${artifact}`));
              return fakeStart()(temporary);
            },
          },
        ),
      ).rejects.toMatchObject({
        category,
        message: expect.stringContaining('bounded evidence incomplete'),
      });
      expect(result(onlyRun())).toMatchObject({
        passed: false,
        failureCategory: category,
        phases: [{ name: 'probe', passed: code === 0 }],
        phaseEvidenceFailures: [{ name: 'probe', artifact }],
      });
    },
  );

  it('never publishes success when the completion marker cannot be written', async () => {
    const previous = await run([]);
    await expect(
      runDatabaseVerification(
        { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive, keepRuns: 1 },
        {
          phases: [],
          capacity: ample,
          start: async (temporary) => {
            mkdirSync(join(onlyRun(previous), '.ctr-db-verification-finalized'));
            return fakeStart()(temporary);
          },
        },
      ),
    ).rejects.toMatchObject({ category: 'archive-finalization-failed' });
    expect(result(previous).passed).toBe(true);
    expect(result(onlyRun(previous))).toMatchObject({
      passed: false,
      archiveFinalizationFailed: true,
    });
  });

  it('reports a retention failure separately from the committed result', async () => {
    const warning = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const completed = await runDatabaseVerification(
        { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive, keepRuns: 1 },
        {
          phases: [],
          capacity: ample,
          start: async (temporary) => {
            chmodSync(archive, 0o755);
            return fakeStart()(temporary);
          },
        },
      );
      expect(result(completed).passed).toBe(true);
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        'Warning: owned database verification archive retention failed.\n',
      );
    } finally {
      warning.mockRestore();
    }
  });

  it('preserves an owned marker without an atomic result during pruning', async () => {
    mkdirSync(archive, { mode: 0o700 });
    const incomplete = join(archive, 'run-2000-01-01T00-00-00-000Z-AAAAAA');
    mkdirSync(incomplete, { mode: 0o700 });
    writeFileSync(join(incomplete, '.ctr-db-verification-finalized'), '', { mode: 0o600 });
    expect(await pruneArchive(archive, 0)).toEqual([]);
    expect(existsSync(incomplete)).toBe(true);
  });

  it('distinguishes filesystem space from inode capacity before starting', async () => {
    for (const [capacity, category] of [
      [
        { filesystemAvailableBytes: 1, filesystemAvailableInodes: 10 ** 7 },
        'filesystem-space-insufficient',
      ],
      [
        { filesystemAvailableBytes: 2 ** 40, filesystemAvailableInodes: 5 },
        'filesystem-inodes-insufficient',
      ],
    ] as const) {
      await expect(
        runDatabaseVerification(
          { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive },
          {
            phases: [],
            start: fakeStart(),
            capacity: async () => ({ ...capacity, userQuota: 'enforced-not-measured' }),
          },
        ),
      ).rejects.toThrow(category);
    }
    expect(roots).toEqual([]);
    expect(readdirSync(parent).filter((name) => name.startsWith('ctrverify-'))).toEqual([]);
  });

  it('retains a bounded number of marked runs and ignores unmarked directories', async () => {
    mkdirSync(archive, { mode: 0o700 });
    mkdirSync(join(archive, 'run-2000-01-01T00-00-00-000Z-AAAAAA'));
    const oldest = await run([], { keepRuns: 2 });
    utimesSync(join(oldest, 'result.json'), 1, 1);
    const previous = await run([], { keepRuns: 2 });
    const completed = await run([], { keepRuns: 2 });
    const names = readdirSync(archive).sort();
    expect(names).toHaveLength(3);
    expect(names[0]).toBe('run-2000-01-01T00-00-00-000Z-AAAAAA');
    expect(names.slice(1).sort()).toEqual([basename(previous), basename(completed)].sort());
    expect(await pruneArchive(archive, 1)).toHaveLength(1);
  });

  it('preserves the current archive when another finalized result sorts newer', async () => {
    const previous = await run([]);
    const future = Date.now() / 1000 + 3600;
    utimesSync(join(previous, 'result.json'), future, future);
    const completed = await run([], { keepRuns: 1 });
    expect(result(completed).passed).toBe(true);
    expect(result(previous).passed).toBe(true);
  });

  it('preserves an active archive when another run finalizes and prunes', async () => {
    mkdirSync(archive, { mode: 0o700 });
    const abandoned = join(archive, 'run-2000-01-01T00-00-00-000Z-AAAAAA');
    mkdirSync(abandoned);
    writeFileSync(join(abandoned, '.ctr-db-verification-run'), '');
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    let resume!: () => void;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const first = runDatabaseVerification(
      { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive, keepRuns: 1 },
      {
        phases: [{ name: 'probe', args: node('console.log("first finished")') }],
        capacity: ample,
        start: async (temporary) => {
          markEntered();
          await paused;
          return fakeStart()(temporary);
        },
      },
    );
    try {
      await entered;
      const active = readdirSync(archive).find((name) => name !== basename(abandoned)) ?? '';
      expect(active).toMatch(/^run-/);
      const other = await run([], { keepRuns: 1 });
      expect(result(other).passed).toBe(true);
      expect(existsSync(join(archive, active, 'capacity.json'))).toBe(true);
      expect(existsSync(join(archive, active, 'result.json'))).toBe(false);
    } finally {
      resume();
      expect(result(await first).passed).toBe(true);
    }
    expect(readdirSync(archive)).toHaveLength(2);
    expect(existsSync(abandoned)).toBe(true);
  });

  it.each([
    ['No space left on device', 'filesystem-space-exhausted'],
    ['Disk quota exceeded', 'user-quota-exhausted'],
  ])('reports startup storage failure from initdb output: %s', async (message, category) => {
    const bin = join(parent, 'fake-bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'initdb'),
      `#!/bin/sh\nprintf '%s\\n' 'synthetic-private-path: ${message}' >&2\nexit 1\n`,
      { mode: 0o700 },
    );
    vi.stubEnv('CTR_TEST_PG_BINDIR', bin);
    try {
      await expect(
        runDatabaseVerification(
          { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive },
          { phases: [], capacity: ample },
        ),
      ).rejects.toMatchObject({ category });
      const finalized = onlyRun();
      expect(result(finalized)).toMatchObject({
        passed: false,
        failureCategory: category,
        dataRetention: 'owned data removed',
      });
      expect(readFileSync(join(finalized, 'result.json'), 'utf8')).not.toContain(
        'synthetic-private-path',
      );
      expect(readdirSync(parent).filter((name) => name.startsWith('ctrverify-'))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('checks the direct parent before entering the phase and clears the owner from its environment', () => {
    const guard = new URL('./support/database-verification-phase-owner.mjs', import.meta.url);
    const args = [
      '--import',
      guard.href,
      '-e',
      'console.log(process.env.CTR_DB_VERIFY_OWNER_PID === undefined ? "phase ran" : "owner leaked");',
    ];
    const run = (owner?: string) => {
      const env = { ...process.env };
      delete env.CTR_DB_VERIFY_OWNER_PID;
      if (owner !== undefined) env.CTR_DB_VERIFY_OWNER_PID = owner;
      return spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 10_000 });
    };
    expect(run('0')).toMatchObject({
      status: 1,
      stdout: '',
      stderr: 'Database verification phase lost its launcher.\n',
    });
    expect(run(String(process.pid))).toMatchObject({ status: 0, stdout: 'phase ran\n' });
    expect(run()).toMatchObject({ status: 0, stdout: 'phase ran\n' });
  });

  it('publishes phase readiness only after the complete PID is written', async () => {
    const pidFile = join(parent, 'publication.pid');
    const openedFile = join(parent, 'publication-opened');
    const releaseFile = join(parent, 'publication-release');
    // Hold the actual fixture between file creation and its first write. The previous
    // existsSync/readFileSync handshake could read an empty file and mistake it for PID 0.
    const interruptedWrite = `
      const fs = require('node:fs');
      const write = fs.writeFileSync;
      fs.writeFileSync = (path, data) => {
        fs.closeSync(fs.openSync(path, 'wx'));
        write(process.env.CTR_PUBLICATION_OPENED, 'ready');
        const deadline = Date.now() + 20000;
        while (!fs.existsSync(process.env.CTR_PUBLICATION_RELEASE)) {
          if (Date.now() > deadline) throw new Error('publication was not released');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
        write(path, data);
      };
    `;
    const phase = spawn(process.execPath, node(interruptedWrite + ownerPhaseScript), {
      stdio: 'ignore',
      env: {
        ...process.env,
        CTR_OWNER_PID_FILE: pidFile,
        CTR_PUBLICATION_OPENED: openedFile,
        CTR_PUBLICATION_RELEASE: releaseFile,
      },
    });
    try {
      await waitFor(() => existsSync(openedFile));
      expect(existsSync(pidFile)).toBe(false);
      writeFileSync(releaseFile, 'continue');
      await waitFor(() => existsSync(pidFile));
      expect(readFileSync(pidFile, 'utf8')).toBe(String(phase.pid));
      expect(alive(phase.pid ?? 0)).toBe(true);
    } finally {
      phase.kill('SIGKILL');
      await waitFor(() => phase.exitCode !== null || phase.signalCode !== null);
    }
  });

  // Fake mode proves only that the phase dies with the launcher and that the launcher's
  // survivors never delete the owned root. Watchdog disposal of real cluster data is proved
  // by the real-PostgreSQL variant below, which runs in the CI database job.
  it('kills its TERM-ignoring phase on launcher death and leaves the owned root to its owner', async () => {
    const pidFile = join(parent, 'owner-phase.pid');
    const owner = spawn(
      process.execPath,
      ['--import', 'tsx', 'test/support/database-verification-owner.ts', parent, archive],
      { stdio: 'ignore', env: { ...process.env, CTR_OWNER_PID_FILE: pidFile } },
    );
    try {
      await waitFor(() => existsSync(pidFile));
      const pid = Number(readFileSync(pidFile, 'utf8'));
      expect(alive(pid)).toBe(true);
      owner.kill('SIGKILL');
      await waitFor(() => !alive(pid));
      // The fake cluster has no independent watchdog, so its root is still retained
      // and visible rather than removed by the launcher's survivors.
      const owned = readdirSync(parent).filter((name) => name.startsWith('ctrverify-'));
      expect(owned).toHaveLength(1);
      expect(existsSync(join(parent, owned[0] ?? '', 'ctrpg-owner', 'data'))).toBe(true);
    } finally {
      owner.kill('SIGKILL');
      await waitFor(() => owner.exitCode !== null || owner.signalCode !== null);
    }
  });

  it('nests launcher tests exactly as the gate socket bound assumes', async () => {
    let temporary = '';
    await runDatabaseVerification(
      { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive },
      {
        phases: [],
        capacity: ample,
        start: async (directory) => {
          temporary = directory;
          return fakeStart()(directory);
        },
      },
    );
    // Below the gate's TMPDIR (the launcher's own ctrverify root), each launcher test adds
    // the remaining GATE_SOCKET_NESTING segments, byte for byte.
    const segments = relative(realpathSync(tmpdir()), temporary).split('/');
    expect(segments.map((name) => name.replace(/[A-Za-z0-9]{6}$/, 'XXXXXX'))).toEqual(
      GATE_SOCKET_NESTING.slice(1),
    );
  });
});

describe('verification diagnostics', () => {
  it('bounds the retained log and redacts secrets split across chunks', () => {
    const log = new BoundedLog([PASSWORD]);
    log.write(Buffer.from(`first ${PASSWORD.slice(0, 10)}`));
    log.write(Buffer.from(`${PASSWORD.slice(10)} end\n`));
    for (let i = 0; i < 5000; i++) log.write(Buffer.from(`line ${i} ${'x'.repeat(40)}\n`));
    log.write(Buffer.from(`${'y'.repeat(100_000)}`));
    const text = log.text();
    expect(text.startsWith('first [redacted] end\n')).toBe(true);
    expect(text).toMatch(/\[\d+ line\(s\) omitted\]/);
    expect(text).toContain('line 4999');
    expect(Buffer.byteLength(text)).toBeLessThan(HEAD_BYTES + TAIL_BYTES + 200);
    expect(log.totalBytes).toBeGreaterThan(300_000);
  });

  it('keeps the storage diagnosis when later output does not match', () => {
    const log = new BoundedLog([]);
    log.write(Buffer.from('Error: ENOSPC: no space left on device, write\n'));
    log.write(Buffer.from('    at writeSync (node:fs:1:1)\nsummary: 1 failed\n'));
    log.text();
    expect(log.storage).toBe('filesystem-space-exhausted');
    const both = new BoundedLog([]);
    for (const line of ['ENOSPC', 'Disk quota exceeded', 'ENOSPC', 'trailing'])
      both.write(Buffer.from(`${line}\n`));
    expect(both.storage).toBe('user-quota-exhausted');
  });

  it('drops an overlong line whole so no fragment of a straddling secret survives', () => {
    const secret = 'SECRETPASSWORD123';
    const log = new BoundedLog([secret]);
    log.write(Buffer.from('before\n'));
    const filler = 'z'.repeat(PARTIAL_LINE_BYTES - 5);
    log.write(Buffer.from(`${filler}${secret.slice(0, 10)}`));
    log.write(Buffer.from(`${secret.slice(10)} more ENOSPC tail`));
    log.write(Buffer.from(' still the same line\nafter\n'));
    const text = log.text();
    expect(text).not.toContain(secret.slice(10));
    expect(text).not.toContain(secret.slice(0, 10));
    expect(text).not.toContain('still the same line');
    expect(text).toBe('before\n[overlong line dropped]\nafter\n');
    expect(log.storage).toBe('filesystem-space-exhausted');
  });

  it('drops an overlong complete line in the same chunk', () => {
    const log = new BoundedLog([]);
    log.write(Buffer.from(`before\n${'z'.repeat(PARTIAL_LINE_BYTES + 1)}\nafter\n`));
    expect(log.text()).toBe('before\n[overlong line dropped]\nafter\n');
  });

  it('detects a storage error split across chunks of a dropped line', () => {
    const log = new BoundedLog([]);
    log.write(Buffer.from(`${'z'.repeat(PARTIAL_LINE_BYTES + 1)}EN`));
    log.write(Buffer.from('OSPC\n'));
    expect(log.storage).toBe('filesystem-space-exhausted');
  });

  it('compares redaction values after the same control-character normalization', () => {
    const log = new BoundedLog(['fixture\u0001value']);
    log.write(Buffer.from('status fixture\u0001value ready\n'));
    expect(log.text()).toBe('status [redacted] ready\n');
  });

  it('decodes multi-byte characters split across chunks', () => {
    const log = new BoundedLog([]);
    const bytes = Buffer.from('caf\u00e9 \u2713 done\n');
    log.write(bytes.subarray(0, 4));
    log.write(bytes.subarray(4, 7));
    log.write(bytes.subarray(7));
    expect(log.text()).toBe('caf\u00e9 \u2713 done\n');
  });

  it('decodes stdout and stderr independently while sharing the retained log', () => {
    const log = new BoundedLog(inheritedSecrets({ API_SECRET: 'first line\r\nsecond line' }));
    const stdout = Buffer.from('café first line\nstdout end');
    log.write(stdout.subarray(0, 4));
    log.write(Buffer.from('stderr second line\n'), 'stderr');
    log.write(stdout.subarray(4));
    expect(log.text()).toBe('stderr [redacted]\ncafé [redacted]\nstdout end\n');
  });

  it('ignores short values of credential-named variables', () => {
    expect(
      inheritedSecrets({
        CI_KEY: '1',
        GITHUB_TOKEN: 'true',
        API_SECRET: 'long-enough-secret',
        HOME: '/home/someone-long',
      }),
    ).toEqual(['long-enough-secret']);
  });

  it('finds cluster roots at any depth under any directory name', async () => {
    const owned = mkdtempSync(join(parent, 'ctrverify-'));
    mkdirSync(join(owned, 'ctrverify-inner', 'ctrpg-nested', 'data', 'ctrpg-not-entered'), {
      recursive: true,
    });
    mkdirSync(join(owned, 'other', 'ctrpg-elsewhere'), { recursive: true });
    mkdirSync(join(owned, 'ctrvt-abcdef', 'ctrverify-ghijkl', 'ctrpg-gate'), { recursive: true });
    mkdirSync(join(owned, 'a', 'b', 'c', 'd', 'e', 'f', 'ctrpg-deep'), { recursive: true });
    mkdirSync(join(owned, 'cache', 'plain'), { recursive: true });
    expect(await clusterRoots(owned)).toEqual([
      'a/b/c/d/e/f/ctrpg-deep',
      'ctrverify-inner/ctrpg-nested',
      'ctrvt-abcdef/ctrverify-ghijkl/ctrpg-gate',
      'other/ctrpg-elsewhere',
    ]);
  });

  it.skipIf(process.getuid?.() === 0)(
    'treats an unreadable directory as possibly holding a cluster root',
    async () => {
      const owned = mkdtempSync(join(parent, 'ctrverify-'));
      mkdirSync(join(owned, 'locked'));
      chmodSync(join(owned, 'locked'), 0);
      try {
        expect(await clusterRoots(owned)).toEqual(['locked']);
      } finally {
        chmodSync(join(owned, 'locked'), 0o700);
      }
    },
  );

  it.each([
    [['ctrverify-inner', 'ctrpg-left']],
    [['ctrvt-abcdef', 'ctrverify-ghijkl', 'ctrpg-left']],
    [['scratch', 'ctrpg-left']],
  ])('reports nested cluster root %j as not disposed instead of deleting it', async (layout) => {
    let nested = '';
    await expect(
      runDatabaseVerification(
        {
          cwd: process.cwd(),
          temporaryParent: parent,
          archiveParent: archive,
          cleanupWaitMs: 200,
        },
        {
          phases: [],
          capacity: ample,
          start: async (temporary) => {
            const cluster = await fakeStart()(temporary);
            nested = join(temporary, ...layout);
            mkdirSync(join(nested, 'data'), { recursive: true });
            writeFileSync(join(nested, 'data', 'PG_VERSION'), '16');
            return cluster;
          },
        },
      ),
    ).rejects.toThrow(/cluster-data-not-disposed/);
    expect(readFileSync(join(nested, 'data', 'PG_VERSION'), 'utf8')).toBe('16');
  });

  it('separates quota from filesystem exhaustion', () => {
    expect(storageFailure('write failed: EDQUOT')).toBe('user-quota-exhausted');
    expect(storageFailure('No space left on device')).toBe('filesystem-space-exhausted');
    expect(storageFailure('ordinary failure')).toBeUndefined();
  });

  it('reports whether the temporary mount enforces a user quota', () => {
    const mountinfo = [
      '22 1 0:21 / / rw,relatime - ext4 /dev/root rw',
      '30 22 0:30 / /tmp rw,nosuid - tmpfs tmpfs rw,usrquota,size=16g',
      '31 22 0:31 / /var/tmp rw - ext4 /dev/sdb rw',
      '32 22 0:32 / /tmp/group rw - ext4 /dev/sdc rw,grpquota',
    ].join('\n');
    expect(quotaFromMountinfo(mountinfo, '/tmp/x')).toBe('enforced-not-measured');
    expect(quotaFromMountinfo(mountinfo, '/var/tmp')).toBe('not-enabled');
    expect(quotaFromMountinfo(mountinfo, '/tmp/group/x')).toBe('unknown');
    expect(quotaFromMountinfo(mountinfo, '/tmpfoo')).toBe('not-enabled');
    expect(quotaFromMountinfo('', '/tmp')).toBe('unknown');
  });

  it('rejects a temporary root too long for the deepest gate PostgreSQL socket', () => {
    // <root>/ctrverify-X/ctrvt-X/ctrverify-X/ctrpg-X/socket/.s.PGSQL.5432 is root + 81 bytes.
    expect(
      Buffer.byteLength(deepestSocketPath('/r', GATE_SOCKET_NESTING)) - Buffer.byteLength('/r'),
    ).toBe(81);
    for (const root of ['/tmp', '/var/tmp', `/${'a'.repeat(18)}`])
      expect(() => assertTemporarySocketRoot(root)).not.toThrow();
    expect(() => assertTemporarySocketRoot(`/${'a'.repeat(19)}`)).toThrow(/at most 19 bytes/);
    expect(() => assertTemporarySocketRoot(`/${'a'.repeat(31)}`)).toThrow(/at most 19 bytes/);
    // Caller-supplied phases start only the launcher's own cluster.
    expect(() =>
      assertTemporarySocketRoot(`/${'a'.repeat(48)}`, PHASE_SOCKET_NESTING),
    ).not.toThrow();
    expect(() => assertTemporarySocketRoot(`/${'a'.repeat(49)}`, PHASE_SOCKET_NESTING)).toThrow(
      /at most 49 bytes/,
    );
  });

  it('fails the fixed gate at preflight when the root cannot hold the nested socket', async () => {
    const long = join(parent, 'x'.repeat(Math.max(1, 20 - Buffer.byteLength(parent))));
    mkdirSync(long, { recursive: true });
    await expect(
      runDatabaseVerification(
        { cwd: process.cwd(), temporaryParent: long, archiveParent: archive },
        { start: fakeStart(), capacity: ample },
      ),
    ).rejects.toThrow(/temporary-root-too-long|too long for PostgreSQL Unix sockets/);
    expect(roots).toEqual([]);
  });

  it('parses only the documented options', () => {
    expect(
      parseVerificationArguments(['--temp-root', '/t', '--keep-runs', '3'], '/r/packages/db'),
    ).toMatchObject({
      temporaryParent: '/t',
      keepRuns: 3,
      archiveParent: '/r/.artifacts/db-verification',
    });
    expect(parseVerificationArguments([], '/r').phaseTimeoutMs).toBeUndefined();
    expect(parseVerificationArguments([], '/r').shard).toBeUndefined();
    expect(PHASE_TIMEOUT_MS).toBe(15 * 60_000);
    expect(parseVerificationArguments(['--phase-timeout-minutes', '45'], '/r').phaseTimeoutMs).toBe(
      45 * 60_000,
    );
    expect(parseVerificationArguments(['--shard', '1/2'], '/r').shard).toEqual({
      index: 1,
      count: 2,
    });
    expect(parseVerificationArguments(['--shard', '2/2'], '/r').shard).toEqual({
      index: 2,
      count: 2,
    });
    for (const args of [
      ['--phase-timeout-minutes', '0'],
      ['--phase-timeout-minutes', '241'],
      ['--phase-timeout-minutes', '1.5'],
      ['--database-url', 'postgres://x'],
      ['--temp-root'],
      ['--keep-runs', 'many'],
      ['--temp-root', '/a', '--temp-root', '/b'],
      ['--shard'],
      ['--shard', '1/1'],
      ['--shard', '0/2'],
      ['--shard', '3/2'],
      ['--shard', '1/17'],
      ['--shard', '01/2'],
      ['--shard', 'a/b'],
      ['--shard', '1/2', '--shard', '2/2'],
    ])
      expect(() => parseVerificationArguments(args, '/r')).toThrow(/usage: verify:owned/);
  });

  it('builds exact complementary phase lists for sharded runs while keeping unsharded default intact', () => {
    expect(verificationPhases()).toBe(DATABASE_VERIFICATION_PHASES);
    const shard1 = verificationPhases({ index: 1, count: 2 });
    expect(shard1.map((phase) => phase.name)).toEqual([
      'inventory',
      'tests',
      'catalog',
      'idempotency',
      'migrations',
      'fixtures-first',
      'fixtures-repeat',
    ]);
    expect(shard1.find((phase) => phase.name === 'tests')?.args).toEqual([
      'node_modules/vitest/vitest.mjs',
      'run',
      '--maxWorkers=2',
      '--shard=1/2',
      '--reporter=default',
      '--reporter=./test/support/owned-timing-reporter.ts',
    ]);
    const shard2 = verificationPhases({ index: 2, count: 2 });
    expect(shard2.map((phase) => phase.name)).toEqual(['inventory', 'tests']);
    expect(shard2.find((phase) => phase.name === 'tests')?.args).toEqual([
      'node_modules/vitest/vitest.mjs',
      'run',
      '--maxWorkers=2',
      '--shard=2/2',
      '--reporter=default',
      '--reporter=./test/support/owned-timing-reporter.ts',
    ]);
    for (const bad of [
      { index: 0, count: 2 },
      { index: 3, count: 2 },
      { index: 1, count: 1 },
      { index: 1, count: 17 },
      { index: 1.5, count: 2 },
    ])
      expect(() => validateVerificationShard(bad)).toThrow(/shard must be/);
  });

  it('records shard metadata and timings in result.json and rejects invalid shards before startup', async () => {
    await expect(run([], { shard: { index: 3, count: 2 } })).rejects.toMatchObject({
      category: 'invalid-arguments',
    });
    expect(roots).toEqual([]);

    const evidence = await run(
      [
        {
          name: 'probe',
          args: node('console.log(process.env.DB_TESTS_REQUIRED, process.env.CTR_FIXTURE_TESTS)'),
        },
      ],
      { shard: { index: 2, count: 2 } },
    );
    const summary = JSON.parse(readFileSync(join(evidence, 'result.json'), 'utf8')) as {
      passed: boolean;
      shard?: { index: number; count: number };
      phases: { name: string; durationMs: number }[];
      timings: {
        capacityCheckMs: number;
        clusterStartMs: number;
        clusterCloseMs: number;
        disposalWaitMs: number;
        totalMs: number;
      };
    };
    expect(summary).toMatchObject({
      passed: true,
      shard: { index: 2, count: 2 },
    });
    expect(summary.phases[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(summary.timings.totalMs).toBeGreaterThanOrEqual(0);
    expect(summary.timings.clusterStartMs).toBeGreaterThanOrEqual(0);
    expect(summary.timings.clusterCloseMs).toBeGreaterThanOrEqual(0);
    expect(readFileSync(join(evidence, 'probe.log'), 'utf8').trim()).toBe('1 1');
  });

  it('enforces the gate socket bound on sharded runs before starting a cluster', async () => {
    const long = join(parent, 'x'.repeat(Math.max(1, 20 - Buffer.byteLength(parent))));
    mkdirSync(long, { recursive: true });
    await expect(
      runDatabaseVerification(
        {
          cwd: process.cwd(),
          temporaryParent: long,
          archiveParent: archive,
          shard: { index: 2, count: 2 },
        },
        { start: fakeStart(), capacity: ample },
      ),
    ).rejects.toThrow(/temporary-root-too-long|too long for PostgreSQL Unix sockets/);
    expect(roots).toEqual([]);
  });
});

const realEnabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!realEnabled)('owned database verification with real PostgreSQL', () => {
  it('runs a phase against the private cluster, then stops the server and removes its root', async () => {
    const evidence = await runDatabaseVerification(
      { cwd: process.cwd(), temporaryParent: parent, archiveParent: archive },
      {
        phases: [
          {
            name: 'query',
            args: [
              '--input-type=module',
              '-e',
              "import pg from 'pg'; const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); const r = await c.query(\"SELECT extnamespace::regnamespace::text AS s FROM pg_extension WHERE extname = 'btree_gist'\"); console.log('btree_gist in ' + r.rows[0].s); await c.end();",
            ],
            expectedOutput: /btree_gist in public/,
          },
        ],
      },
    );
    const owned = JSON.parse(readFileSync(join(evidence, 'owned.json'), 'utf8')) as {
      temporary: string;
      socketDirectory: string;
      serverPid: number;
    };
    expect(owned.serverPid).toBeGreaterThan(0);
    // Inside the gate this is its deepest socket, so it must match the preflight model exactly.
    expect(Buffer.byteLength(join(owned.socketDirectory, '.s.PGSQL.5432'))).toBe(
      Buffer.byteLength(deepestSocketPath(realpathSync(parent), PHASE_SOCKET_NESTING)),
    );
    expect(alive(owned.serverPid)).toBe(false);
    expect(existsSync(owned.temporary)).toBe(false);
  }, 60_000);

  it('disposes the real cluster through its own watchdog when the launcher is killed', async () => {
    const pidFile = join(parent, 'real-phase.pid');
    const owner = spawn(
      process.execPath,
      ['--import', 'tsx', 'test/support/database-verification-owner.ts', parent, archive, 'real'],
      { stdio: 'ignore', env: { ...process.env, CTR_OWNER_PID_FILE: pidFile } },
    );
    try {
      await waitFor(() => existsSync(pidFile), 45_000);
      const pid = Number(readFileSync(pidFile, 'utf8'));
      const temporary = readdirSync(parent).find((name) => name.startsWith('ctrverify-')) ?? '';
      const ownedRoots = () =>
        readdirSync(join(parent, temporary)).filter((name) => name.startsWith('ctrpg-'));
      expect(ownedRoots()).toHaveLength(1);
      owner.kill('SIGKILL');
      await waitFor(() => !alive(pid) && ownedRoots().length === 0, 30_000);
    } finally {
      owner.kill('SIGKILL');
      await waitFor(() => owner.exitCode !== null || owner.signalCode !== null);
    }
  }, 90_000);
});

describe('owned shard timing summary', () => {
  const prefix = 'CTR_OWNED_FILE_MS_V1 ';
  const id = '0123456789abcdef';
  const line =
    prefix +
    JSON.stringify([
      [id, 320],
      ['aaaaaaaaaaaaaaaa', null],
    ]);
  it('emits only successful run observations, distinguishing a skipped file from a fast one', async () => {
    const reporter = new OwnedTimingReporter();
    type Module = Parameters<typeof reporter.onTestRunEnd>[0][number];
    const file = (relativeModuleId: string, state = 'passed', duration = 0.1) =>
      ({
        relativeModuleId,
        state: () => state,
        diagnostic: () => ({ duration }),
      }) as unknown as Module;
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      const passed = file('test/database-verification.test.ts');
      await reporter.onTestRunEnd([passed], [], 'failed');
      await reporter.onTestRunEnd([passed], [], 'interrupted');
      await reporter.onTestRunEnd([passed, passed], [], 'passed');
      await reporter.onTestRunEnd([file('test/support/nested.test.ts')], [], 'passed');
      await reporter.onTestRunEnd([file('test/a.test.ts', 'passed', Number.NaN)], [], 'passed');
      expect(write).not.toHaveBeenCalled();
      await reporter.onTestRunEnd([passed, file('test/example.test.ts', 'skipped')], [], 'passed');
      expect(write).toHaveBeenCalledOnce();
      const output = String(write.mock.calls[0]?.[0]);
      expect(output).not.toContain('.test.ts');
      expect(parseTimingLine(output)).toMatch(
        /^CTR_OWNED_FILE_MS_V1 \[\["1af41319dfdd3aa9",0\],\["[0-9a-f]{16}",null\]\]$/,
      );
    } finally {
      write.mockRestore();
    }
  });
  it('retains only the timing marker and numeric or skipped observations', () => {
    const log = new BoundedLog([]);
    log.write(Buffer.from('unrelated output\n' + line + '\nmore output\n'));
    expect(parseTimingLine(log.text())).toBe(line);
  });
  it('discards missing, truncated, ambiguous or invalid observations', () => {
    for (const raw of [
      '',
      line + line,
      line + '\n' + line,
      'log: ' + line,
      line.slice(0, -2),
      line + '\n' + prefix + '[',
      line + 'unexpected',
      prefix + 'x'.repeat(4000),
    ])
      expect(parseTimingLine(raw)).toBeUndefined();
    for (const value of [
      [],
      [
        [id, 1],
        [id, 2],
      ],
      [[id, -1]],
      [[id, 1.1]],
      [[id, 1_200_001]],
      [[id, '123']],
      [['test/not-allowed.test.ts', 1]],
      [[id, 2, 'extra']],
    ])
      expect(parseTimingLine(prefix + JSON.stringify(value))).toBeUndefined();
  });
});
