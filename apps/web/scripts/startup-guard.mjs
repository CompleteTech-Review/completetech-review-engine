// Startup guard for the web process.
//
// Loaded with `node --import` before Next.js starts, in the local `dev` and `start`
// scripts and in the standalone container CMD. An invalid BILLING_MODE exits with
// status 1 before Next binds a port or reports ready, so the orchestrator never routes
// traffic to a process that would return HTTP 500 for every page.
//
// Two things are checked, in every process the guard runs in:
//
// 1. The value in the environment the process starts with, validated with
//    `parseBillingMode` from @ctr/config. The banner uses the same parser.
// 2. In the launcher, the value Next would read from the app's `.env*` files. The guard
//    runs Next's env loader (`@next/env`) on the app directory with the same dev or
//    production mode, and only the BILLING_MODE it resolves is checked.
//
// The loader runs in an isolated instance, and process.env is restored afterwards. Next's
// own loader is therefore loaded later with exactly the environment Next's CLI would give
// it, so the dev server keeps the values the CLI sets (NODE_ENV, NEXT_RUNTIME, ...).
//
// Next forks its dev server and workers with this preload inherited. Only such a fork
// skips step 2: it has the Next marker and an IPC channel from the process that forked it.
// Environment variables alone never skip anything, so setting the markers from outside
// does not weaken the check.
//
// Nothing here prints a value: the ConfigError names only the allowed modes, and Next's
// loader errors are printed as their message only, which names a file, never its contents.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ConfigError, parseBillingMode } from '@ctr/config';

// This file lives in <app>/scripts, and the standalone server.js lives in <app>, so this
// is the directory Next.js uses as the app in every launch path.
const appDir = fileURLToPath(new URL('..', import.meta.url));

// Resolve `next` from this app, so `@next/env` is the one that Next's install uses.
const requireFromNext = createRequire(import.meta.resolve('next/package.json'));

// `next dev` is the only subcommand that loads development files. The standalone server
// is started without a subcommand and runs in production mode.
const dev = process.argv[2] === 'dev';

// The standalone server.js sets NODE_ENV=production after this preload, so the files it
// loads are the production ones whatever NODE_ENV the container was started with. The Next
// CLI keeps the NODE_ENV it runs with, so the CLI path is left as it is.
const isNextCli = /[\\/]next[\\/]dist[\\/]bin[\\/]next$/.test(process.argv[1] ?? '');

const isNextChild =
  (process.env['NEXT_PRIVATE_WORKER'] === '1' || process.env['IS_NEXT_WORKER'] === 'true') &&
  typeof process.send === 'function';

// Next logs a failed env file as "Failed to load env from <file>" with the error object.
// Print only the message: it names the file, never its contents.
const envLog = {
  info() {},
  warn() {},
  error(message) {
    process.stderr.write(`${message}\n`);
  },
};

/**
 * Load a fresh instance of Next's env loader, without leaving it in the module cache. If
 * Next's own instance was cached before, it is put back, so Next still gets its own state.
 */
function loadIsolatedNextEnv() {
  const key = requireFromNext.resolve('@next/env');
  const sharedEntry = requireFromNext.cache[key];
  delete requireFromNext.cache[key];
  try {
    return requireFromNext('@next/env');
  } finally {
    delete requireFromNext.cache[key];
    if (sharedEntry !== undefined) {
      requireFromNext.cache[key] = sharedEntry;
    }
  }
}

function restoreProcessEnv(before) {
  for (const key of Object.keys(process.env)) {
    if (!(key in before)) {
      delete process.env[key];
    }
  }
  for (const [key, value] of Object.entries(before)) {
    if (process.env[key] !== value) {
      process.env[key] = value;
    }
  }
}

/** The BILLING_MODE Next would resolve from the app's env files, then process.env restored. */
function billingModeFromAppEnvFiles() {
  const before = { ...process.env };
  try {
    if (!isNextCli) {
      process.env['NODE_ENV'] = 'production';
    }
    const { loadEnvConfig } = loadIsolatedNextEnv();
    loadEnvConfig(appDir, dev, envLog, false);
    return process.env['BILLING_MODE'];
  } finally {
    restoreProcessEnv(before);
  }
}

function checkStartupConfiguration() {
  // A real Next child inherits the environment its launcher already checked, so it checks
  // only what it starts with and skips the app's env files (its launcher read them).
  const billingMode = isNextChild ? process.env['BILLING_MODE'] : billingModeFromAppEnvFiles();
  parseBillingMode(billingMode);
}

try {
  checkStartupConfiguration();
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`);
  } else {
    process.stderr.write('Invalid configuration: startup check failed\n');
  }
  process.exit(1);
}
