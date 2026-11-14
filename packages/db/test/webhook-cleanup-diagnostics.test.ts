import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify, stripVTControlCharacters } from 'node:util';
import { expect, it } from 'vitest';
import { webhookCleanupDiagnostics } from './support/webhook-cleanup-diagnostics.js';

const execute = promisify(execFile);
const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
const support = fileURLToPath(new URL('./support/', import.meta.url));
const helper = fileURLToPath(new URL('./support/webhook-cleanup-diagnostics.ts', import.meta.url));

async function pendingHook(phase: string, instrumented = true) {
  const directory = await mkdtemp(join(support, '.cleanup-diagnostic-probe-'));
  const testFile = join(directory, 'probe.test.ts');
  const configFile = join(directory, 'vitest.config.mjs');
  const env = { ...process.env };
  for (const key of ['DATABASE_URL', 'DB_TESTS_REQUIRED', 'CTR_FIXTURE_TESTS', 'NODE_OPTIONS'])
    delete env[key];
  try {
    await writeFile(
      configFile,
      `export default { test: { include: [${JSON.stringify(testFile)}], hookTimeout: 40 } };`,
    );
    await writeFile(
      testFile,
      `import { afterAll, aroundAll, it } from 'vitest';
import { webhookCleanupDiagnostics } from ${JSON.stringify(helper)};
const diagnostics = webhookCleanupDiagnostics();
const close = (name) => name === ${JSON.stringify(phase)} ? new Promise(() => {}) : Promise.resolve();
let supervisorExited;
const supervisor = new Promise(resolve => { supervisorExited = resolve; });
${instrumented ? 'aroundAll(async (runSuite) => { try { await runSuite(); } finally { diagnostics.report(); } });' : ''}
it('passes its body', () => {});
afterAll(async () => {
  ${instrumented ? 'diagnostics.observeSupervisor(supervisor);' : ''}
  const run = ${instrumented ? '(name, action) => diagnostics.run(name, action)' : '(_name, action) => action()'};
  await Promise.all([
    run('tenant pool close', () => close('tenant pool close')),
    run('metadata pool close', () => close('metadata pool close')),
  ]);
  await run('fixture close', async () => { await close('fixture close'); supervisorExited(); });
});`,
    );
    try {
      const result = await execute(process.execPath, [cli, 'run', '--config', configFile], {
        cwd: dirname(dirname(support)),
        env,
        timeout: 10000,
      });
      return { code: 0, output: stripVTControlCharacters(result.stdout + result.stderr) };
    } catch (error) {
      const result = error as { code: number; stdout: string; stderr: string };
      return { code: result.code, output: stripVTControlCharacters(result.stdout + result.stderr) };
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

it('preserves the original timeout failure without diagnostics before instrumentation', async () => {
  const result = await pendingHook('tenant pool close', false);
  expect(result.code).toBe(1);
  expect(result.output).toContain('Hook timed out in 40ms');
  expect(result.output).not.toContain('Webhook cleanup diagnostics:');
});

it.each(['tenant pool close', 'metadata pool close', 'fixture close'])(
  'identifies pending %s after a real hook timeout without hiding the failure',
  async (phase) => {
    const result = await pendingHook(phase);
    expect(result.code).toBe(1);
    expect(result.output).toContain('Hook timed out in 40ms');
    const match = /Webhook cleanup diagnostics: (\{[^\n]+\})/.exec(result.output);
    expect(match).not.toBeNull();
    const snapshot = JSON.parse(match![1]!) as {
      phases: { phase: string; state: string; elapsedMs: number }[];
    };
    expect(snapshot.phases).toContainEqual({
      phase,
      state: 'pending',
      elapsedMs: expect.any(Number),
    });
    expect(snapshot.phases).toContainEqual({
      phase: 'supervisor exit',
      state: 'pending',
      elapsedMs: expect.any(Number),
    });
    const other = phase === 'tenant pool close' ? 'metadata pool close' : 'tenant pool close';
    expect(snapshot.phases.find((entry) => entry.phase === other)?.state).toBe('passed');
    expect(snapshot.phases.every((entry) => entry.elapsedMs >= 0)).toBe(true);
  },
);

it('keeps successful teardown silent', async () => {
  const result = await pendingHook('none');
  expect(result.code).toBe(0);
  expect(result.output).not.toContain('Webhook cleanup diagnostics:');
});

it('preserves error identity and excludes exception content from its diagnostic', async () => {
  const snapshots: unknown[] = [];
  const diagnostics = webhookCleanupDiagnostics((snapshot) => snapshots.push(snapshot));
  const original = new Error('private connection details');
  await expect(
    diagnostics.run('metadata pool close', async () => {
      throw original;
    }),
  ).rejects.toBe(original);
  diagnostics.report();
  expect(snapshots).toEqual([
    { phases: [{ phase: 'metadata pool close', state: 'failed', elapsedMs: expect.any(Number) }] },
  ]);
  expect(JSON.stringify(snapshots)).not.toContain(original.message);
});

it('distinguishes a settled supervisor from pending fixture cleanup with phase durations', async () => {
  let time = 0;
  const snapshots: unknown[] = [];
  const diagnostics = webhookCleanupDiagnostics(
    (snapshot) => snapshots.push(snapshot),
    () => time,
  );
  let exited!: () => void;
  const supervisor = new Promise<void>((resolve) => {
    exited = resolve;
  });
  diagnostics.observeSupervisor(supervisor);
  await diagnostics.run('tenant pool close', async () => {
    time = 12;
  });
  await diagnostics.run('metadata pool close', async () => {
    time = 20;
  });
  let complete!: () => void;
  const pending = diagnostics.run(
    'fixture close',
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
  );
  time = 30;
  exited();
  await supervisor;
  time = 45;
  diagnostics.report();
  expect(snapshots).toEqual([
    {
      phases: [
        { phase: 'supervisor exit', state: 'passed', elapsedMs: 30 },
        { phase: 'tenant pool close', state: 'passed', elapsedMs: 12 },
        { phase: 'metadata pool close', state: 'passed', elapsedMs: 8 },
        { phase: 'fixture close', state: 'pending', elapsedMs: 25 },
      ],
    },
  ]);
  complete();
  await pending;
  snapshots.length = 0;
  diagnostics.report();
  expect(snapshots).toEqual([]);
});
