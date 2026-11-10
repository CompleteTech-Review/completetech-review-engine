import { FIXTURE_TARGETS, type FixtureTarget } from './billing-loader.js';

export interface LoadArguments {
  readonly target: FixtureTarget;
  readonly schema?: string;
}

const USAGE = 'usage: load-billing-fixtures --target <development|ci> [--schema <name>]';
// Exact, lowercase addresses. Anything else, including other loopback addresses, is refused.
const LOCAL_ADDRESSES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1']);
// node-postgres (pg-connection-string 2.x) re-encodes a whole connection string when it contains
// a space, or a `%` followed by a non-hex character, or a `%` followed by one hex digit and then a
// non-hex character. After that rewrite, query names and values can resolve to different hosts
// than a direct URL parse. The guard refuses every such string rather than mirroring the rewrite.
// This regex is a deliberate strict superset of the driver's rewrite: it also refuses a trailing
// `%` or `%X`, which the driver does not rewrite, because those inputs are not unambiguously
// parseable either. The guard is not narrowed to the driver's exact regex. Percent-encode the
// value to make the connection string acceptable.
const DRIVER_REWRITE_TRIGGER = /[ ]|%(?![0-9a-f]{2})/i;

/**
 * Parse the fixture CLI arguments. `--target` is mandatory, so a bare invocation cannot
 * load fixtures by accident. Diagnostics name the option but never echo a supplied value.
 */
export function parseLoadArguments(argv: readonly string[]): LoadArguments {
  const values: { target?: string; schema?: string } = {};
  for (let index = 0; index < argv.length; index += 1) {
    const match = /^--(target|schema)(?:=(.*))?$/.exec(argv[index] ?? '');
    if (match === null) {
      throw new Error(`unknown argument. ${USAGE}`);
    }
    const name = match[1] === 'target' ? 'target' : 'schema';
    let value = match[2];
    if (value === undefined) {
      value = argv[index + 1];
      index += 1;
    }
    if (value === undefined || value.length === 0 || value.startsWith('--')) {
      throw new Error(`--${name} requires a value`);
    }
    if (values[name] !== undefined) {
      throw new Error(`--${name} may be specified once`);
    }
    values[name] = value;
  }

  if (values.target === undefined) {
    throw new Error(`--target is required. ${USAGE}`);
  }
  if (!(FIXTURE_TARGETS as readonly string[]).includes(values.target)) {
    throw new Error(`unknown --target; expected one of: ${FIXTURE_TARGETS.join(', ')}`);
  }
  const target = values.target as FixtureTarget;
  return values.schema === undefined ? { target } : { target, schema: values.schema };
}

/**
 * CLI-only guard. Refuse to load fixtures unless every address node-postgres would connect to
 * is local. `src/load-billing-fixtures.ts` is the only caller. `loadBillingFixtures` trusts the
 * Pool it is given, so programmatic callers own their targeting.
 *
 * Host resolution follows node-postgres 8.23 with pg-connection-string 2.x, for URLs the driver
 * parses without rewriting (see DRIVER_REWRITE_TRIGGER):
 *   1. the last `host` query parameter, if non-empty, is the host;
 *   2. otherwise the URL hostname, percent-decoded, if non-empty;
 *   3. otherwise `PGHOST`, if set;
 *   4. otherwise node-postgres connects to `localhost`.
 * Each host must be exactly `localhost`, `127.0.0.1` or `::1`, or an absolute path (a Unix socket
 * directory). A comma-separated list is local only if every entry is local. `hostaddr` (the last
 * URL parameter value) and `PGHOSTADDR` must also be local. node-postgres 8.23 ignores both, so
 * this is defense in depth against a driver that honours them, not current target resolution.
 *
 * Only `postgres:` and `postgresql:` URLs are accepted. Diagnostics never include the URL,
 * because it carries credentials.
 */
export function assertLocalFixtureDatabase(
  connectionString: string,
  env: Readonly<Record<string, string | undefined>>,
): void {
  if (env['NODE_ENV'] === 'production') {
    throw new Error('billing fixtures refuse to load when NODE_ENV is production');
  }
  if (connectionString.length === 0) {
    throw new Error('DATABASE_URL is required to load billing fixtures');
  }
  if (DRIVER_REWRITE_TRIGGER.test(connectionString)) {
    throw new Error(
      'DATABASE_URL contains a space or a percent sign not followed by two hex digits. ' +
        'node-postgres rewrites some such strings before parsing, so this target is refused ' +
        'as ambiguous. Percent-encode the value.',
    );
  }

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL connection URL');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme');
  }

  let addresses: string[];
  try {
    addresses = [...resolveConnectionHosts(url, env), ...resolveHostAddresses(url, env)];
  } catch {
    throw new Error('DATABASE_URL host could not be decoded; refusing this target');
  }
  if (!addresses.every(isLocalAddress)) {
    throw new Error(
      'billing fixtures load only into a loopback PostgreSQL database; refusing this target',
    );
  }
}

/**
 * The hosts node-postgres will try, in its precedence order, for a URL it parses without
 * rewriting. Exported so tests can compare it with the driver's own resolution.
 */
export function resolveConnectionHosts(
  url: URL,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const hostParam = lastParam(url, 'host');
  if (hostParam !== undefined && hostParam.length > 0) {
    return hostParam.split(',');
  }
  const hostname = decodeURIComponent(url.hostname.replace(/^\[(.+)\]$/, '$1'));
  if (hostname.length > 0) {
    return hostname.split(',');
  }
  if (env['PGHOST'] !== undefined && env['PGHOST'].length > 0) {
    return env['PGHOST'].split(',');
  }
  return ['localhost'];
}

function resolveHostAddresses(
  url: URL,
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const values = [lastParam(url, 'hostaddr'), env['PGHOSTADDR']];
  return values.flatMap((value) =>
    value === undefined || value.length === 0 ? [] : value.split(','),
  );
}

/** node-postgres keeps the last value of a repeated query parameter. */
function lastParam(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name);
  return values.length === 0 ? undefined : values[values.length - 1];
}

function isLocalAddress(address: string): boolean {
  return LOCAL_ADDRESSES.has(address) || address.startsWith('/');
}
