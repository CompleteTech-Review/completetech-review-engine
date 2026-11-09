// Startup guard for the web process.
//
// Loaded with `node --import` before Next.js starts, in both the local `dev` and
// `start` scripts and the standalone container CMD. An invalid BILLING_MODE exits
// with status 1 before Next binds a port or reports ready, so the orchestrator never
// routes traffic to a process that would return HTTP 500 for every page.
//
// It uses the same parser as the request-time banner (`parseBillingMode` from
// @ctr/config), so startup and request handling cannot disagree. The rejected value
// is never printed: the ConfigError names only the allowed modes.
import { ConfigError, parseBillingMode } from '@ctr/config';

try {
  parseBillingMode(process.env['BILLING_MODE']);
} catch (error) {
  if (error instanceof ConfigError) {
    process.stderr.write(`${error.message}\n`);
  } else {
    process.stderr.write('Invalid configuration: startup check failed\n');
  }
  process.exit(1);
}
