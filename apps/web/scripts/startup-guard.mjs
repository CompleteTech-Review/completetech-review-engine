// Startup guard for the web process.
//
// Loaded with `node --import` before Next.js starts, in the local `dev` and `start`
// scripts and in the standalone container CMD. An invalid BILLING_MODE exits with
// status 1 before Next binds a port or reports ready, so the orchestrator never routes
// traffic to a process that would return HTTP 500 for every page.
//
// The guard reads the configuration the way Next.js does. It calls Next's own env
// loader (`@next/env`, the module Next uses for `.env*` files) on the app directory,
// with the same dev/production mode, so the value it checks is the value the banner
// reads. Next's precedence applies: process environment, then `.env.<mode>.local`,
// `.env.local`, `.env.<mode>`, `.env`. The loader reads files only; it never writes
// them. Nothing here prints a value: the ConfigError names only the allowed modes.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ConfigError, parseBillingMode } from '@ctr/config';

// Next forks its dev server and its workers with this preload inherited (execArgv and
// NODE_OPTIONS). Those children are marked by Next itself, and they inherit the
// environment of the process that started them, which the launcher has already checked.
// Checking again in a child would use the child's own argv, which has no `dev`
// subcommand, and could refuse a configuration the launcher accepted.
const isNextChild =
  process.env['NEXT_PRIVATE_WORKER'] === '1' || process.env['IS_NEXT_WORKER'] === 'true';

// Next logs a failed env file as "Failed to load env from <file>" with the error object.
// Print only the message: it names the file, never its contents.
const envLog = {
  info() {},
  warn() {},
  error(message) {
    process.stderr.write(`${message}\n`);
  },
};

function checkStartupConfiguration() {
  // This file lives in <app>/scripts, and the standalone server.js lives in <app>, so this
  // is the directory Next.js uses as the app in every launch path.
  const appDir = fileURLToPath(new URL('..', import.meta.url));

  // Resolve `next` from this app, then `@next/env` from that Next.js install, so the loader
  // is the one Next runs with.
  const requireFromNext = createRequire(import.meta.resolve('next/package.json'));
  const { loadEnvConfig } = requireFromNext('@next/env');

  // `next dev` is the only subcommand that loads development files. The standalone server
  // is started without a subcommand and runs in production mode.
  const dev = process.argv[2] === 'dev';

  loadEnvConfig(appDir, dev, envLog, false);
  parseBillingMode(process.env['BILLING_MODE']);
}

if (!isNextChild) {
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
}
