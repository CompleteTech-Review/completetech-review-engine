import { FIXTURE_TARGETS, type FixtureTarget } from './billing-loader.js';

export interface LoadArguments {
  readonly target: FixtureTarget;
  readonly schema?: string;
}

const USAGE = 'usage: load-billing-fixtures --target <development|ci> [--schema <name>]';
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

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
 * Refuse to load fixtures unless the connection is provably local. The check reads every
 * place a host can come from: the URL host, `host` and `hostaddr` query parameters, and
 * the PGHOST and PGHOSTADDR environment variables. Diagnostics never include the URL,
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

  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL connection URL');
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme');
  }

  const hostSources: (string | undefined)[] = [
    url.hostname,
    ...url.searchParams.getAll('host'),
    ...url.searchParams.getAll('hostaddr'),
    env['PGHOST'],
    env['PGHOSTADDR'],
  ];
  const hosts = hostSources.flatMap((source) => (source === undefined ? [] : source.split(',')));
  if (!hosts.every(isLocalHost)) {
    throw new Error(
      'billing fixtures load only into a loopback PostgreSQL database; refusing this target',
    );
  }
}

function isLocalHost(host: string): boolean {
  // A leading slash is a Unix socket directory, which is local by definition.
  return LOOPBACK_HOSTS.has(host) || host.startsWith('/');
}
