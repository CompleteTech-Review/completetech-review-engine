import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readServingPage } from './support/serving';
import {
  launchOwned,
  type OwnedLaunch,
  removeFixtureDiagnosed,
  stopAllOwned,
  SUITE_TEARDOWN_TIMEOUT_MS,
  sweepOwned,
  TEARDOWN_HOOK_TIMEOUT_MS,
  teardownSuite,
  throwAggregate,
} from './support/owned-processes';

// Process-level proof of the startup guard. These tests launch the real `dev` and
// `start` scripts from package.json and the real container CMD from the Dockerfile
// against one production build. The app directory they run in is a temp fixture, so
// the `.env*` files each case writes never touch the checkout. Unit tests of the
// parser cannot show that the launch wiring runs the guard, or that the guard reads
// the same env files Next reads.

const WEB_DIR = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = path.resolve(WEB_DIR, '../..');
const NEXT_BIN = 'node_modules/next/dist/bin/next';
const SPAWN_TIMEOUT_MS = 120_000;
// The guard exits in well under a second. Anything still running after this long has started.
const STARTUP_REFUSAL_MS = 30_000;

// Fake credentials placed in the process environment of every run, and in some env files.
// None may appear in the output or responses of any run.
const FAKE_SECRETS = [
  'sk_test_FAKE_1032_NOT_A_KEY',
  'fake-webhook-secret-1032',
  'fake-aws-secret-1032',
  'postgres://fake_user:FAKE_PW_1032@127.0.0.1:1/none',
];
const FAKE_ENV: Record<string, string> = {
  STRIPE_SECRET_KEY: FAKE_SECRETS[0] ?? '',
  GITHUB_WEBHOOK_SECRET: FAKE_SECRETS[1] ?? '',
  AWS_SECRET_ACCESS_KEY: FAKE_SECRETS[2] ?? '',
  DATABASE_URL: FAKE_SECRETS[3] ?? '',
};

// Rejected values carry a marker so the tests can prove they are never printed.
const REJECTED = 'live-PRIVATE-1032-value';
const INVALID_MODES = [REJECTED, 'Stripe-PRIVATE-1032', ' \t '];
const VALID_MODES: Array<{ value: string | undefined; banner: boolean }> = [
  { value: undefined, banner: true },
  { value: '', banner: true },
  { value: 'disabled', banner: true },
  { value: 'marketplace', banner: false },
  { value: 'stripe', banner: false },
  { value: 'invoice', banner: false },
];

// Every file Next's loader can read from the app directory.
const ENV_FILE_NAMES = [
  '.env',
  '.env.local',
  '.env.development',
  '.env.development.local',
  '.env.production',
  '.env.production.local',
  '.env.test',
  '.env.test.local',
];

type Running = OwnedLaunch;

const live = new Set<Running>();

/**
 * A child process with a minimal environment. Only PATH and HOME are inherited, so a
 * developer's BILLING_MODE, keys or agent variables cannot change a run. The directory
 * holding the test's node binary comes first on PATH.
 */
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env['PATH'] ?? ''}`,
    HOME: process.env['HOME'] ?? tmpdir(),
    ...(process.env['NODE_COMPILE_CACHE'] !== undefined
      ? { NODE_COMPILE_CACHE: process.env['NODE_COMPILE_CACHE'] }
      : {}),
    NEXT_TELEMETRY_DISABLED: '1',
    ...FAKE_ENV,
    ...extra,
  };
}

/** Launches one process under owner control. It stays tracked until it is stopped. */
function launch(
  argv: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Running {
  const running = launchOwned(argv, options);
  live.add(running);
  return running;
}

/**
 * Stops every process this test launched. Stops run concurrently and each is bounded, so the hook
 * budget covers one launch's worst case with margin. Every failure is rethrown, and the survivors
 * are reported by the helper.
 */
afterEach(async () => {
  const { stopped, errors } = await stopAllOwned([...live]);
  for (const running of stopped) {
    live.delete(running);
  }
  throwAggregate(errors, 'stopping test processes failed');
}, TEARDOWN_HOOK_TIMEOUT_MS);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A free loopback port. The test binds 127.0.0.1 only, so nothing outside the run is reachable. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === 'object') {
          resolve(address.port);
        } else {
          reject(new Error('no loopback port available'));
        }
      });
    });
  });
}

function redactSecrets(text: string): string {
  return FAKE_SECRETS.reduce((clean, secret) => clean.split(secret).join('[redacted]'), text);
}

/** A valid mode: the process serves the home page, and the banner appears only for disabled. */
async function expectServing(running: Running, port: number, banner: boolean): Promise<void> {
  // The body is read inside each attempt, so a stalled body is retried within the same deadline.
  const page = await readServingPage(`http://127.0.0.1:${port}/`, {
    deadlineAt: Date.now() + SPAWN_TIMEOUT_MS,
    beforeAttempt: () => {
      if (running.child.exitCode !== null) {
        // Secrets are redacted: the fake values must never reach a failure message either.
        const tail = redactSecrets(running.output()).slice(-1_500);
        throw new Error(
          `process exited with code ${running.child.exitCode} before it responded:\n${tail}`,
        );
      }
    },
  });
  const body = page.body;
  expect(page.status).toBe(200);
  expect(body).toContain('Reviews that show their evidence.');
  expect(body.includes('aria-label="Test mode"')).toBe(banner);
  for (const secret of FAKE_SECRETS) {
    expect(running.output()).not.toContain(secret);
    expect(body).not.toContain(secret);
  }
}

/**
 * An invalid mode: the process exits non-zero, nothing answers on the port, Next never
 * reports ready, and neither the rejected value nor any fake secret is printed.
 */
async function expectRefusedBeforeListening(
  running: Running,
  port: number,
  forbidden: readonly string[],
): Promise<void> {
  // A process that keeps running has accepted the invalid mode: fail now, not at the test timeout.
  const exitCode = await Promise.race([
    running.exit,
    sleep(STARTUP_REFUSAL_MS).then(() => 'still running' as const),
  ]);
  expect(exitCode, 'the process accepted an invalid BILLING_MODE and kept running').not.toBe(
    'still running',
  );
  expect(exitCode).not.toBe(0);
  await expect(
    fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) }),
  ).rejects.toThrow();

  const output = running.output();
  expect(output).toContain('BILLING_MODE must be one of disabled, marketplace, stripe, invoice');
  expect(output).not.toMatch(/Ready|Local:/);
  for (const value of [...forbidden, ...FAKE_SECRETS]) {
    expect(output).not.toContain(value);
  }
}

function packageScript(name: 'dev' | 'start'): string {
  const manifest = JSON.parse(readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  const script = manifest.scripts[name];
  if (script === undefined) {
    throw new Error(`apps/web/package.json has no "${name}" script`);
  }
  return script;
}

/** The package script with its port replaced by a free loopback port. */
function loopbackScript(script: string, port: number): string {
  if (!/ -p \d+/.test(script)) {
    throw new Error(`script does not set a port with -p: ${script}`);
  }
  return script.replace(/ -p \d+/, ` -p ${port} -H 127.0.0.1`);
}

/** Environment for one run. `processEnv` sets BILLING_MODE in the process environment. */
function runEnv(base: Record<string, string>, processEnv?: string): NodeJS.ProcessEnv {
  const env = childEnv(base);
  if (processEnv !== undefined) {
    env['BILLING_MODE'] = processEnv;
  }
  return env;
}

/** Replace the env files in one directory this suite owns. Only ENV_FILE_NAMES are touched. */
function setEnvFiles(dir: string, files: Record<string, string>): void {
  for (const name of ENV_FILE_NAMES) {
    rmSync(path.join(dir, name), { force: true });
  }
  for (const [name, contents] of Object.entries(files)) {
    if (!ENV_FILE_NAMES.includes(name)) {
      throw new Error(`not an env file the loader reads: ${name}`);
    }
    writeFileSync(path.join(dir, name), contents);
  }
}

/** Every `.env*` file in a directory, with contents. Used to prove the checkout is untouched. */
function envSnapshot(dir: string): Map<string, string> {
  const snapshot = new Map<string, string>();
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.env')) {
      snapshot.set(name, readFileSync(path.join(dir, name), 'utf8'));
    }
  }
  return snapshot;
}

function dockerfileText(): string {
  return readFileSync(path.join(WEB_DIR, 'Dockerfile'), 'utf8');
}

/** The Dockerfile's CMD exec form, parsed as a JSON array. */
function dockerCmd(dockerfile: string): string[] {
  const match = /^CMD (\[.*\])$/m.exec(dockerfile);
  if (match?.[1] === undefined) {
    throw new Error('Dockerfile has no exec-form CMD');
  }
  const argv = JSON.parse(match[1]) as unknown;
  if (!Array.isArray(argv) || !argv.every((part) => typeof part === 'string')) {
    throw new Error('Dockerfile CMD is not a string array');
  }
  return argv;
}

/**
 * Lay out the runtime stage exactly as the Dockerfile does: every `COPY --from=build`
 * line is applied in order, with /repo mapped to this checkout and /deploy mapped to the
 * production-only @ctr/config deploy made in the build stage.
 */
function assembleRuntime(dockerfile: string, deployRoot: string, runtimeRoot: string): void {
  const copies = [...dockerfile.matchAll(/^COPY --from=build (?:--chown=\S+ )?(\S+) (\S+)$/gm)];
  if (copies.length === 0) {
    throw new Error('Dockerfile has no COPY --from=build lines');
  }
  for (const [, source = '', destination = ''] of copies) {
    let from: string;
    if (source.startsWith('/repo/')) {
      from = path.join(REPO_ROOT, source.slice('/repo/'.length));
    } else if (source.startsWith('/deploy/')) {
      from = path.join(deployRoot, source.slice('/deploy/'.length));
    } else {
      throw new Error(`unmapped COPY source in Dockerfile: ${source}`);
    }
    const to = path.join(runtimeRoot, destination);
    mkdirSync(path.dirname(to), { recursive: true });
    if (statSync(from).isDirectory()) {
      // verbatimSymlinks keeps pnpm's relative links, as a Docker COPY does.
      cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    } else {
      copyFileSync(from, to);
    }
  }
}

/** Copy only production content; ancestor names and ordinary files are retained. */
function copyProductionBuild(buildDir: string, destination: string): void {
  cpSync(buildDir, destination, {
    recursive: true,
    filter: (entry) =>
      path.relative(buildDir, entry) === '' ||
      !lstatSync(entry).isDirectory() ||
      !['standalone', 'cache', 'dev'].includes(path.basename(entry)),
  });
}

it('copies production files beneath a dev ancestor while excluding only generated directories', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'ctr-production-copy-'));
  const source = path.join(root, 'dev', '.next');
  const destination = path.join(root, 'copied');
  const retained = [
    'BUILD_ID',
    'development.js',
    'assets/dev',
    'assets/cache',
    'assets/standalone',
  ];
  const excluded = ['standalone/server.js', 'cache/data', 'chunks/dev/data', 'chunks/cache/data'];
  try {
    for (const file of [...retained, ...excluded]) {
      const target = path.join(source, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, file);
    }
    copyProductionBuild(source, destination);
    for (const file of retained) {
      expect(readFileSync(path.join(destination, file), 'utf8')).toBe(file);
    }
    for (const directory of ['standalone', 'cache', 'chunks/dev', 'chunks/cache']) {
      expect(existsSync(path.join(destination, directory))).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * A copy of the app directory that `next dev` and `next start` can run as-is. It is made in
 * the gitignored `.artifacts/` directory, exactly two levels below the repo root: next.config.ts
 * derives the monorepo root from `../..`, and Turbopack needs node_modules inside that root.
 * Sources are copied; node_modules is a link to this checkout's install, and the app's
 * tsconfig extends the checkout's tsconfig.base.json by the same relative path.
 */
function assembleAppFixture(): string {
  const artifacts = path.join(REPO_ROOT, '.artifacts');
  mkdirSync(artifacts, { recursive: true });
  const appFixture = mkdtempSync(path.join(artifacts, 'web-startup-'));
  for (const file of ['package.json', 'next.config.ts', 'tsconfig.json', 'next-env.d.ts']) {
    copyFileSync(path.join(WEB_DIR, file), path.join(appFixture, file));
  }
  cpSync(path.join(WEB_DIR, 'app'), path.join(appFixture, 'app'), { recursive: true });
  mkdirSync(path.join(appFixture, 'scripts'), { recursive: true });
  copyFileSync(
    path.join(WEB_DIR, 'scripts', 'startup-guard.mjs'),
    path.join(appFixture, 'scripts', 'startup-guard.mjs'),
  );
  // The production build, without the standalone copy or caches.
  copyProductionBuild(path.join(WEB_DIR, '.next'), path.join(appFixture, '.next'));
  symlinkSync(path.join(WEB_DIR, 'node_modules'), path.join(appFixture, 'node_modules'), 'dir');
  return appFixture;
}

let tmpRoot = '';
let appFixture = '';
let runtimeApp = '';
let dockerfile = '';
let checkoutEnvBefore = new Map<string, string>();

beforeAll(() => {
  tmpRoot = mkdtempSync(path.join(tmpdir(), 'ctr-web-startup-'));
  const deployRoot = path.join(tmpRoot, 'deploy');
  const runtimeRoot = path.join(tmpRoot, 'runtime');
  dockerfile = dockerfileText();
  checkoutEnvBefore = envSnapshot(WEB_DIR);

  // One production build serves every case: the mode is never baked in.
  execFileSync(process.execPath, [NEXT_BIN, 'build'], {
    cwd: WEB_DIR,
    env: childEnv({ NODE_ENV: 'production' }),
    stdio: 'pipe',
  });

  // The Dockerfile's build stage runs this exact deploy command.
  expect(dockerfile).toContain('pnpm --filter @ctr/config deploy --prod --legacy /deploy/config');
  execFileSync(
    'pnpm',
    ['--filter', '@ctr/config', 'deploy', '--prod', '--legacy', path.join(deployRoot, 'config')],
    {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: 'pipe',
    },
  );

  appFixture = assembleAppFixture();

  mkdirSync(runtimeRoot, { recursive: true });
  assembleRuntime(dockerfile, deployRoot, runtimeRoot);
  runtimeApp = path.join(runtimeRoot, 'apps', 'web');
}, 600_000);

/**
 * Teardown order: stop every owned process, then remove the fixtures only if that sweep succeeded.
 * A failed sweep keeps the fixtures and the survivor error. The environment check always runs, and
 * each removal is attempted on its own, so one failure does not hide another.
 */
afterAll(async () => {
  await teardownSuite({
    sweep: async () => {
      await sweepOwned();
    },
    check: () => {
      // The checkout's own env files must be exactly as they were before the suite ran.
      expect(envSnapshot(WEB_DIR)).toEqual(checkoutEnvBefore);
    },
    removals: [
      () => {
        // Remove only what this suite created: its own fixture, its own temp dir, and the
        // .artifacts directory if it is now empty. Removal errors stay visible.
        if (appFixture !== '') {
          removeFixtureDiagnosed(appFixture, path.join(REPO_ROOT, '.artifacts'), 'web-startup-');
        }
      },
      () => {
        if (appFixture !== '') {
          try {
            rmdirSync(path.dirname(appFixture));
          } catch {
            // Not empty: something else lives there, so leave it alone.
          }
        }
      },
      () => {
        if (tmpRoot !== '') {
          removeFixtureDiagnosed(tmpRoot, tmpdir(), 'ctr-web-startup-');
        }
      },
    ],
  });
}, SUITE_TEARDOWN_TIMEOUT_MS);

describe('container entrypoint', () => {
  it('runs the startup guard before server.js and copies the guard and @ctr/config into the runtime', () => {
    expect(dockerCmd(dockerfile)).toEqual([
      'node',
      '--import',
      './apps/web/scripts/startup-guard.mjs',
      'apps/web/server.js',
    ]);
    const runtimeRoot = path.dirname(path.dirname(runtimeApp));
    expect(statSync(path.join(runtimeRoot, 'apps/web/scripts/startup-guard.mjs')).isFile()).toBe(
      true,
    );
    expect(
      statSync(path.join(runtimeRoot, 'node_modules/@ctr/config/dist/index.js')).isFile(),
    ).toBe(true);
    // The guard's dependency resolves from the runtime copy, not the checkout.
    expect(
      statSync(path.join(runtimeRoot, 'node_modules/@ctr/config/node_modules/zod')).isDirectory(),
    ).toBe(true);
  });

  it.each(INVALID_MODES)(
    'exits before listening for an invalid BILLING_MODE (%j)',
    async (value) => {
      setEnvFiles(runtimeApp, {});
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: runEnv({ NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' }, value),
      });
      await expectRefusedBeforeListening(running, port, [value]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(VALID_MODES)(
    'serves every valid process-env mode (BILLING_MODE=$value)',
    async ({ value, banner }) => {
      setEnvFiles(runtimeApp, {});
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: runEnv({ NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' }, value),
      });
      await expectServing(running, port, banner);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    'refuses an invalid BILLING_MODE set only in apps/web/.env, as Next reads it',
    async () => {
      setEnvFiles(runtimeApp, {
        '.env': `BILLING_MODE=${REJECTED}\nSTRIPE_SECRET_KEY=${FAKE_SECRETS[0]}\n`,
      });
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: runEnv({ NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' }),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    'lets a process-env value override an invalid apps/web/.env, as Next does',
    async () => {
      setEnvFiles(runtimeApp, { '.env': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: runEnv(
          { NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' },
          'invoice',
        ),
      });
      await expectServing(running, port, false);
    },
    SPAWN_TIMEOUT_MS,
  );
});

// Local start runs in production mode: .env, .env.local, .env.production and
// .env.production.local apply, and .env.development does not.
describe('local start script', () => {
  it.each(INVALID_MODES)(
    'exits before listening for an invalid process-env BILLING_MODE (%j)',
    async (value) => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'production' }, value),
      });
      await expectRefusedBeforeListening(running, port, [value]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(VALID_MODES)(
    'serves every valid process-env mode (BILLING_MODE=$value)',
    async ({ value, banner }) => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'production' }, value),
      });
      await expectServing(running, port, banner);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(['.env', '.env.local', '.env.production', '.env.production.local'])(
    'exits before listening when an invalid BILLING_MODE is set only in %s',
    async (file) => {
      setEnvFiles(appFixture, {
        [file]: `BILLING_MODE=${REJECTED}\nSTRIPE_SECRET_KEY=${FAKE_SECRETS[0]}\n`,
      });
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'production' }),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  // Precedence, as Next's loader resolves it: process env, then .env.production.local,
  // .env.local, .env.production, .env. A higher source that is valid hides a lower
  // source that is invalid, and a lower source that is invalid is never read.
  it.each([
    {
      name: '.env.production.local (valid) overrides an invalid .env',
      files: {
        '.env.production.local': 'BILLING_MODE=marketplace\n',
        '.env': `BILLING_MODE=${REJECTED}\n`,
      },
      processEnv: undefined,
      banner: false,
    },
    {
      name: '.env.local (valid) overrides an invalid .env.production',
      files: {
        '.env.local': 'BILLING_MODE=invoice\n',
        '.env.production': `BILLING_MODE=${REJECTED}\n`,
      },
      processEnv: undefined,
      banner: false,
    },
    {
      name: 'a valid process env value overrides an invalid .env',
      files: { '.env': `BILLING_MODE=${REJECTED}\n` },
      processEnv: 'stripe',
      banner: false,
    },
    {
      name: 'an invalid process env value is refused even when .env is valid',
      files: { '.env': 'BILLING_MODE=disabled\n' },
      processEnv: REJECTED,
      banner: undefined,
    },
    {
      name: 'an invalid .env.development is never read in production mode',
      files: { '.env.development': `BILLING_MODE=${REJECTED}\n` },
      processEnv: undefined,
      banner: true,
    },
    {
      name: 'a blank .env value resolves to disabled',
      files: { '.env': 'BILLING_MODE=\n' },
      processEnv: undefined,
      banner: true,
    },
  ])(
    '$name',
    async ({ files, processEnv, banner }) => {
      setEnvFiles(appFixture, files);
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'production' }, processEnv),
      });
      if (banner === undefined) {
        await expectRefusedBeforeListening(running, port, [REJECTED]);
      } else {
        await expectServing(running, port, banner);
      }
    },
    SPAWN_TIMEOUT_MS,
  );
});

// Next sets these markers on the children it forks. Set from outside, they must not change
// the outcome on any supported launcher: validation must still run and refuse.
const EXTERNAL_MARKERS = [
  { name: 'NEXT_PRIVATE_WORKER=1', env: { NEXT_PRIVATE_WORKER: '1' } },
  { name: 'IS_NEXT_WORKER=true', env: { IS_NEXT_WORKER: 'true' } },
];

describe('externally set Next worker markers (start and container)', () => {
  it.each(EXTERNAL_MARKERS)(
    'local start refuses an invalid process-env mode with $name',
    async ({ env }) => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'production', ...env }, REJECTED),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(EXTERNAL_MARKERS)(
    'local start refuses an invalid .env.production with $name',
    async ({ env }) => {
      setEnvFiles(appFixture, { '.env.production': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'production', ...env }),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(EXTERNAL_MARKERS)(
    'local start still serves a valid mode with $name',
    async ({ env }) => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'production', ...env }, 'stripe'),
      });
      await expectServing(running, port, false);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(EXTERNAL_MARKERS)(
    'container CMD refuses an invalid process-env mode with $name',
    async ({ env }) => {
      setEnvFiles(runtimeApp, {});
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: runEnv(
          { NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1', ...env },
          REJECTED,
        ),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(EXTERNAL_MARKERS)(
    'container CMD refuses an invalid apps/web/.env with $name',
    async ({ env }) => {
      setEnvFiles(runtimeApp, { '.env': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: runEnv({ NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1', ...env }),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );
});

// The standalone server.js sets NODE_ENV=production after the preload, so the container reads
// the production env files whatever NODE_ENV it was started with. Local `next start` keeps the
// NODE_ENV it runs with. Both behaviours are pinned here.
describe('NODE_ENV selects the env files each entrypoint reads', () => {
  const containerEnv = (nodeEnv: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv =>
    runEnv({ NODE_ENV: nodeEnv, PORT: '0', HOSTNAME: '127.0.0.1', ...extra });

  it.each([{ file: '.env.production' }, { file: '.env.local' }])(
    'container refuses an invalid $file when started with NODE_ENV=test',
    async ({ file }) => {
      setEnvFiles(runtimeApp, { [file]: `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: containerEnv('test', { PORT: String(port) }),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    'container serves when an invalid .env.test is present, because the container never reads it',
    async () => {
      setEnvFiles(runtimeApp, { '.env.test': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: path.dirname(path.dirname(runtimeApp)),
        env: containerEnv('test', { PORT: String(port) }),
      });
      await expectServing(running, port, true);
      expect(running.output()).not.toContain(REJECTED);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    'local start under NODE_ENV=test still refuses an invalid .env.test',
    async () => {
      setEnvFiles(appFixture, { '.env.test': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'test' }),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    'local start under NODE_ENV=test ignores an invalid .env.production',
    async () => {
      setEnvFiles(appFixture, { '.env.production': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv({ NODE_ENV: 'test' }),
      });
      await expectServing(running, port, true);
      expect(running.output()).not.toContain(REJECTED);
    },
    SPAWN_TIMEOUT_MS,
  );
});

// Dev runs last: `next dev` writes into the fixture's .next and would replace the
// production build that the cases above serve from.
describe('local dev script', () => {
  it.each(INVALID_MODES)(
    'exits before listening for an invalid process-env BILLING_MODE (%j)',
    async (value) => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const running = launch(['sh', '-c', command], { cwd: appFixture, env: runEnv({}, value) });
      await expectRefusedBeforeListening(running, port, [value]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    'exits before listening when an invalid BILLING_MODE is set only in .env.development.local',
    async () => {
      setEnvFiles(appFixture, { '.env.development.local': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const running = launch(['sh', '-c', command], { cwd: appFixture, env: runEnv({}) });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it(
    'ignores an invalid .env.production in development mode',
    async () => {
      setEnvFiles(appFixture, { '.env.production': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const running = launch(['sh', '-c', command], { cwd: appFixture, env: runEnv({}) });
      await expectServing(running, port, true);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(VALID_MODES.filter((mode) => mode.value === undefined || mode.value === 'stripe'))(
    'serves a valid process-env mode (BILLING_MODE=$value)',
    async ({ value, banner }) => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const running = launch(['sh', '-c', command], { cwd: appFixture, env: runEnv({}, value) });
      await expectServing(running, port, banner);
    },
    SPAWN_TIMEOUT_MS,
  );
});

describe('externally set Next worker markers (dev)', () => {
  it.each(EXTERNAL_MARKERS)(
    'dev refuses an invalid process-env mode with $name',
    async ({ env }) => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const running = launch(['sh', '-c', command], {
        cwd: appFixture,
        env: runEnv(env, REJECTED),
      });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(EXTERNAL_MARKERS)(
    'dev refuses an invalid .env.development.local with $name',
    async ({ env }) => {
      setEnvFiles(appFixture, { '.env.development.local': `BILLING_MODE=${REJECTED}\n` });
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const running = launch(['sh', '-c', command], { cwd: appFixture, env: runEnv(env) });
      await expectRefusedBeforeListening(running, port, [REJECTED]);
    },
    SPAWN_TIMEOUT_MS,
  );
});

/** Environment of the dev server process Next forks (titled `next-server`), read from /proc (Linux). */
function nextForkedChildEnvironments(running: Running): Array<Record<string, string>> {
  const rows = execFileSync('ps', ['-eo', 'pid=,pgid=,args='], { encoding: 'utf8' }).split('\n');
  const children: Array<Record<string, string>> = [];
  for (const row of rows) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(row);
    if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
      continue;
    }
    if (Number(match[2]) !== running.child.pid || !match[3].startsWith('next-server')) {
      continue;
    }
    const environ = readFileSync(`/proc/${match[1]}/environ`, 'utf8');
    const entries = Object.fromEntries(
      environ
        .split('\0')
        .filter((entry) => entry.includes('='))
        .map((entry) => {
          const at = entry.indexOf('=');
          return [entry.slice(0, at), entry.slice(at + 1)];
        }),
    );
    children.push(entries);
  }
  return children;
}

describe('dev server child environment with NODE_ENV unset', () => {
  // Next's CLI sets NODE_ENV and NEXT_RUNTIME before it forks the dev server, which takes its
  // environment from the values captured at that point. A preload that changed Next's env
  // loader state would lose them.
  it.skipIf(!existsSync('/proc/self/environ'))(
    'the forked dev server keeps NODE_ENV and NEXT_RUNTIME that Next CLI sets',
    async () => {
      setEnvFiles(appFixture, {});
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const env = { ...childEnv({}) };
      Reflect.deleteProperty(env, 'NODE_ENV');
      const running = launch(['sh', '-c', command], { cwd: appFixture, env });
      await expectServing(running, port, true);

      const children = nextForkedChildEnvironments(running);
      expect(children.length).toBeGreaterThan(0);
      for (const child of children) {
        expect(child['NODE_ENV']).toBe('development');
        expect(child['NEXT_RUNTIME']).toBe('nodejs');
      }
    },
    SPAWN_TIMEOUT_MS,
  );
});
