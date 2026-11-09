import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// Process-level proof of the startup guard. These tests launch the real `dev` and
// `start` scripts from package.json and the real container CMD and COPY lines from
// the Dockerfile, then check the process: an invalid BILLING_MODE must exit before
// anything listens, and every valid mode must serve from one build. Unit tests of
// the parser cannot show that the launch wiring runs the guard.

const WEB_DIR = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = path.resolve(WEB_DIR, '../..');
const NEXT_BIN = 'node_modules/next/dist/bin/next';
const DEPLOY_COMMAND = ['--filter', '@ctr/config', 'deploy', '--prod', '--legacy'];

// Fake credentials placed in the environment of every run. None may appear in the
// output of any run, and the rejected BILLING_MODE values must not appear either.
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

const INVALID_MODES = ['live-PRIVATE-1032-value', 'Stripe-PRIVATE-1032', ' \t '];
const VALID_MODES: Array<{ value: string | undefined; banner: boolean }> = [
  { value: undefined, banner: true },
  { value: '', banner: true },
  { value: 'disabled', banner: true },
  { value: 'marketplace', banner: false },
  { value: 'stripe', banner: false },
  { value: 'invoice', banner: false },
];

const SPAWN_TIMEOUT_MS = 120_000;
// The guard exits in well under a second. Anything still running after this long has started.
const STARTUP_REFUSAL_MS = 30_000;

interface Running {
  readonly child: ChildProcess;
  readonly exit: Promise<number | null>;
  output(): string;
}

const live = new Set<Running>();

/**
 * A child process with a minimal environment. Only PATH and HOME are inherited, so
 * a developer's BILLING_MODE, keys or agent variables cannot change a run. The
 * directory holding the test's node binary comes first on PATH.
 */
function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env['PATH'] ?? ''}`,
    HOME: process.env['HOME'] ?? tmpdir(),
    NEXT_TELEMETRY_DISABLED: '1',
    ...FAKE_ENV,
    ...extra,
  };
}

function launch(
  argv: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Running {
  const [command = '', ...args] = argv;
  // detached: the child leads its own process group, so stop() can end everything it started.
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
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
  const running: Running = { child, exit, output: () => captured };
  live.add(running);
  return running;
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group has already exited.
  }
}

async function stop(running: Running): Promise<void> {
  if (running.child.exitCode === null && running.child.signalCode === null) {
    signalGroup(running.child, 'SIGTERM');
    const exited = await Promise.race([
      running.exit.then(() => true),
      sleep(5_000).then(() => false),
    ]);
    if (!exited) {
      signalGroup(running.child, 'SIGKILL');
    }
  }
  await running.exit;
  live.delete(running);
}

afterEach(async () => {
  for (const running of [...live]) {
    await stop(running);
  }
});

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

async function waitForResponse(port: number, running: Running): Promise<Response> {
  const deadline = Date.now() + SPAWN_TIMEOUT_MS;
  for (;;) {
    if (running.child.exitCode !== null) {
      throw new Error(`process exited with code ${running.child.exitCode} before it responded`);
    }
    try {
      return await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) });
    } catch (error) {
      if (Date.now() > deadline) {
        throw error;
      }
      await sleep(250);
    }
  }
}

/** A valid mode: the process serves the home page, and the banner appears only for disabled. */
async function expectServing(running: Running, port: number, banner: boolean): Promise<void> {
  const response = await waitForResponse(port, running);
  const body = await response.text();
  expect(response.status).toBe(200);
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
 * Lay out the runtime stage exactly as the Dockerfile does: every
 * `COPY --from=build` line is applied in order, with /repo mapped to this checkout
 * and /deploy mapped to the production-only @ctr/config deploy made in the build stage.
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

let tmpRoot = '';
let runtimeRoot = '';
let dockerfile = '';
// `next build` and `next dev` rewrite next-env.d.ts, a tracked file. It is restored after
// the suite so the checkout is left as it was found.
const NEXT_ENV_PATH = path.join(WEB_DIR, 'next-env.d.ts');
let originalNextEnv = '';

beforeAll(() => {
  originalNextEnv = readFileSync(NEXT_ENV_PATH, 'utf8');
  tmpRoot = mkdtempSync(path.join(tmpdir(), 'ctr-web-startup-'));
  const deployRoot = path.join(tmpRoot, 'deploy');
  runtimeRoot = path.join(tmpRoot, 'runtime');
  dockerfile = dockerfileText();

  // One production build serves every mode: the mode is never baked in.
  execFileSync(process.execPath, [NEXT_BIN, 'build'], {
    cwd: WEB_DIR,
    env: childEnv({ NODE_ENV: 'production' }),
    stdio: 'pipe',
  });

  // The Dockerfile's build stage runs this exact deploy command.
  expect(dockerfile).toContain('pnpm --filter @ctr/config deploy --prod --legacy /deploy/config');
  execFileSync('pnpm', [...DEPLOY_COMMAND, path.join(deployRoot, 'config')], {
    cwd: REPO_ROOT,
    env: process.env,
    stdio: 'pipe',
  });

  mkdirSync(runtimeRoot, { recursive: true });
  assembleRuntime(dockerfile, deployRoot, runtimeRoot);
}, 600_000);

afterAll(() => {
  if (originalNextEnv !== '') {
    writeFileSync(NEXT_ENV_PATH, originalNextEnv);
  }
  if (tmpRoot !== '') {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

describe('container entrypoint', () => {
  it('runs the startup guard before server.js and copies the guard and @ctr/config into the runtime', () => {
    const argv = dockerCmd(dockerfile);
    expect(argv).toEqual([
      'node',
      '--import',
      './apps/web/scripts/startup-guard.mjs',
      'apps/web/server.js',
    ]);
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
      const port = await freePort();
      const running = launch(dockerCmd(dockerfile), {
        cwd: runtimeRoot,
        env: childEnv({
          BILLING_MODE: value,
          NODE_ENV: 'production',
          PORT: String(port),
          HOSTNAME: '127.0.0.1',
        }),
      });
      await expectRefusedBeforeListening(running, port, [value]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(VALID_MODES)(
    'serves every valid mode from the same build (BILLING_MODE=$value)',
    async ({ value, banner }) => {
      const port = await freePort();
      const env = childEnv({ NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1' });
      if (value !== undefined) {
        env['BILLING_MODE'] = value;
      }
      const running = launch(dockerCmd(dockerfile), { cwd: runtimeRoot, env });
      await expectServing(running, port, banner);
    },
    SPAWN_TIMEOUT_MS,
  );
});

describe('local start script', () => {
  it.each(INVALID_MODES)(
    'exits before listening for an invalid BILLING_MODE (%j)',
    async (value) => {
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const running = launch(['sh', '-c', command], {
        cwd: WEB_DIR,
        env: childEnv({ BILLING_MODE: value, NODE_ENV: 'production' }),
      });
      await expectRefusedBeforeListening(running, port, [value]);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each(VALID_MODES)(
    'serves every valid mode from the same build (BILLING_MODE=$value)',
    async ({ value, banner }) => {
      const port = await freePort();
      const command = loopbackScript(packageScript('start'), port);
      const env = childEnv({ NODE_ENV: 'production' });
      if (value !== undefined) {
        env['BILLING_MODE'] = value;
      }
      const running = launch(['sh', '-c', command], { cwd: WEB_DIR, env });
      await expectServing(running, port, banner);
    },
    SPAWN_TIMEOUT_MS,
  );
});

// Dev runs last: `next dev` writes into .next and would replace the production build
// the tests above serve from.
describe('local dev script', () => {
  it(
    'exits before listening for an invalid BILLING_MODE',
    async () => {
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const running = launch(['sh', '-c', command], {
        cwd: WEB_DIR,
        env: childEnv({ BILLING_MODE: INVALID_MODES[0] ?? '' }),
      });
      await expectRefusedBeforeListening(running, port, [INVALID_MODES[0] ?? '']);
    },
    SPAWN_TIMEOUT_MS,
  );

  it.each([
    { value: undefined, banner: true },
    { value: 'stripe', banner: false },
  ])(
    'serves a valid mode (BILLING_MODE=$value)',
    async ({ value, banner }) => {
      const port = await freePort();
      const command = loopbackScript(packageScript('dev'), port);
      const env = childEnv({});
      if (value !== undefined) {
        env['BILLING_MODE'] = value;
      }
      const running = launch(['sh', '-c', command], { cwd: WEB_DIR, env });
      await expectServing(running, port, banner);
    },
    SPAWN_TIMEOUT_MS,
  );
});
