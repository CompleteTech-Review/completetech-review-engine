import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { assertLocalFixtureDatabase, resolveConnectionHosts } from '../src/fixtures/load-args.js';

// Pure guard checks. Each refused URL carries a password marker; no refusal may print it.
const SECRET = 'do-not-print-this-password';
const require = createRequire(import.meta.url);
// node-postgres' own resolver, so the guard is checked against the driver it protects.
const ConnectionParameters = require('pg/lib/connection-parameters.js') as new (config: string) => {
  host: string;
};

// The guard's refusal regex (see load-args.ts) is a strict superset of the strings the driver
// rewrites. The guard refuses every string the driver rewrites, and also some strings the driver
// does not rewrite, such as otherwise-valid URLs ending in `%` or `%4`. The guard refuses any
// space and any `%` not followed by two hex digits. The driver rewrites a space, a `%` followed by
// a non-hex character, and a `%` followed by one hex digit and then a non-hex character.
const DRIVER_REWRITE_TRIGGER = /[ ]|%(?![0-9a-f]{2})/i;

const NO_ENV = {} as Readonly<Record<string, string | undefined>>;

function accepts(url: string, env: Readonly<Record<string, string | undefined>> = NO_ENV): boolean {
  try {
    assertLocalFixtureDatabase(url, env);
    return true;
  } catch {
    return false;
  }
}

function refusalMessage(
  url: string,
  env: Readonly<Record<string, string | undefined>> = NO_ENV,
): string {
  try {
    assertLocalFixtureDatabase(url, env);
  } catch (error) {
    return String(error);
  }
  throw new Error(`expected refusal for ${url}`);
}

const LOCAL_URLS = [
  'postgres://ctr:ctr@localhost:5432/ctr',
  'postgres://ctr:ctr@127.0.0.1:5432/ctr',
  'postgresql://ctr:ctr@[::1]:5432/ctr',
  // Socket forms: the hostname is empty and the socket directory is the host parameter.
  'postgres:///ctr?host=/var/run/postgresql',
  'postgres://ctr@localhost/ctr?host=/tmp/sock',
  // The socket directory percent-encoded as the URL hostname.
  'postgresql://%2Fvar%2Frun%2Fpostgresql/ctr',
  // An empty last host parameter falls back to the URL hostname, as node-postgres does.
  'postgres://ctr@localhost/ctr?host=',
  'postgres://ctr@localhost/ctr?host=db.example.com&host=',
  // Repeated host parameters: the last value wins, in both parsers.
  'postgres://ctr@db.example.com/ctr?host=db.example.com&host=localhost',
  // No host at all: node-postgres connects to localhost.
  'postgres:///ctr',
  // Percent-escapes that are well formed do not trigger the driver's rewrite.
  'postgres://ctr@localhost/ctr?application_name=%41b',
];

const REMOTE_URLS = [
  `postgres://ctr:${SECRET}@db.example.com:5432/ctr`,
  `postgres://ctr:${SECRET}@localhost/ctr?host=db.example.com`,
  `postgres://ctr:${SECRET}@localhost/ctr?host=/tmp/sock,db.example.com`,
  `postgres://ctr:${SECRET}@localhost/ctr?hostaddr=10.0.0.5`,
  // Repeated hostaddr: the last value is the one checked, so a local first value does not help.
  `postgres://ctr:${SECRET}@localhost/ctr?hostaddr=127.0.0.1&hostaddr=10.0.0.5`,
  `postgres://ctr:${SECRET}@LOCALHOST/ctr`,
  `postgres://ctr:${SECRET}@127.0.0.2/ctr`,
  `postgres://ctr:${SECRET}@localhost.example.com/ctr`,
  `postgres://ctr:${SECRET}@%ZZ/ctr`,
  // Repeated host parameters: the last value is what node-postgres connects to.
  `postgres://ctr:${SECRET}@localhost/ctr?host=localhost&host=db.example.com`,
  // An empty last value falls back to the remote URL hostname.
  `postgres://ctr:${SECRET}@db.example.com/ctr?host=localhost&host=`,
  // The driver rewrites these strings. After the rewrite, the two `h%6Fst` and `%zz` strings
  // resolve to db.example.com, and the `host=localhost` string resolves to localhost. The guard
  // refuses all three because they are rewritten, whatever the driver resolves them to.
  `postgres://ctr:${SECRET}@db.example.com/ctr?h%6Fst=localhost&application_name=a b`,
  `postgres://ctr:${SECRET}@db.example.com/ctr?h%6Fst=localhost&x=%zz`,
  `postgres://ctr:${SECRET}@db.example.com/ctr?host=localhost&application_name=a b`,
];

describe('billing fixture connection guard', () => {
  it('accepts every local form, including Unix sockets, empty host parameters and defaults', () => {
    for (const url of LOCAL_URLS) {
      expect(accepts(url), url).toBe(true);
    }
    expect(accepts('postgres:///ctr', { PGHOST: '/var/run/postgresql' })).toBe(true);
    expect(accepts('postgres:///ctr', { PGHOST: '' })).toBe(true);
    expect(accepts('postgres://ctr:ctr@localhost/ctr', { PGHOSTADDR: '127.0.0.1' })).toBe(true);
  });

  it('refuses every remote, redirected or non-canonical form, without printing the URL', () => {
    for (const url of REMOTE_URLS) {
      expect(accepts(url), url).toBe(false);
      const message = refusalMessage(url);
      expect(message).not.toContain(SECRET);
      expect(message).not.toContain('db.example.com');
    }
  });

  it('refuses a space or malformed percent-escape even when the driver would resolve it locally', () => {
    // Fail closed. A space, or a `%` followed by a non-hex character, is rewritten by the driver,
    // so a local host is refused too. A URL ending in `%` or `%4` is not rewritten, but the guard
    // refuses it as not unambiguously parseable. That is a deliberate superset, and the guard is
    // not narrowed to the driver's regex.
    for (const url of [
      'postgres://ctr@localhost/ctr?application_name=a b',
      'postgres://ctr@localhost/ctr?x=%zz',
      'postgres://ctr@localhost/ctr?x=100%',
      'postgres://ctr@localhost/ctr?x=%4',
    ]) {
      expect(accepts(url), url).toBe(false);
      expect(refusalMessage(url)).toMatch(/refused as ambiguous/);
    }
  });

  it('refuses a remote PGHOST that a host-less URL inherits, and a remote PGHOSTADDR (defense in depth)', () => {
    expect(accepts('postgres:///ctr', { PGHOST: 'db.example.com' })).toBe(false);
    expect(accepts('postgres:///ctr', { PGHOST: '/var/run/postgresql,db.example.com' })).toBe(
      false,
    );
    expect(accepts('postgres://ctr@localhost/ctr', { PGHOSTADDR: '10.0.0.5' })).toBe(false);
    // A URL host overrides PGHOST, so PGHOST matters only when the URL has no host.
    expect(accepts(`postgres://ctr:${SECRET}@localhost/ctr`, { PGHOST: 'db.example.com' })).toBe(
      true,
    );
    const message = refusalMessage(`postgres://ctr:${SECRET}@/ctr`, { PGHOST: 'db.example.com' });
    expect(message).not.toContain('db.example.com');
    expect(message).not.toContain(SECRET);
  });

  it('refuses production, missing, malformed and non-PostgreSQL connection strings', () => {
    expect(refusalMessage('postgres://ctr:ctr@localhost/ctr', { NODE_ENV: 'production' })).toMatch(
      /NODE_ENV is production/,
    );
    expect(refusalMessage('')).toMatch(/DATABASE_URL is required/);
    expect(refusalMessage(`not-a-url-${SECRET}`)).toMatch(/not a valid PostgreSQL connection URL/);
    expect(refusalMessage(`not-a-url-${SECRET}`)).not.toContain(SECRET);
    // A string containing a space is refused by the guard, and its message never echoes it either.
    expect(refusalMessage(`not a url ${SECRET}`)).not.toContain(SECRET);
    expect(refusalMessage('mysql://ctr@localhost/ctr')).toMatch(/scheme/);
    expect(refusalMessage('socket://localhost/ctr')).toMatch(/scheme/);
  });

  it('resolves exactly the hosts node-postgres connects to, for every URL it parses without rewriting', () => {
    const corpus: [string, Record<string, string>][] = [
      ...LOCAL_URLS.map((url): [string, Record<string, string>] => [url, {}]),
      ...REMOTE_URLS.map((url): [string, Record<string, string>] => [url, {}]),
      ['postgres:///ctr', { PGHOST: '/var/run/postgresql' }],
      ['postgres:///ctr', { PGHOST: 'db.example.com' }],
      ['postgres:///ctr', { PGHOST: '' }],
      ['postgres://ctr@localhost/ctr?host=db.example.com', { PGHOST: '/tmp' }],
      ['postgres://ctr@db.example.com/ctr?host=localhost', { PGHOST: 'db.example.com' }],
      ['postgres://ctr@db.example.com/ctr?host=localhost&host=db.example.com', {}],
      ['postgres://ctr@db.example.com/ctr?h%6Fst=localhost', {}],
    ];
    for (const [url, env] of corpus) {
      // Skipped here, and covered by refusal tests instead: `hostaddr` inputs (the guard also
      // requires them to be local, which the driver does not model) and inputs the guard refuses
      // as rewrite triggers (some the driver rewrites, others it does not, and the guard refuses
      // both kinds, so there is no accepted resolution to compare).
      if (url.includes('hostaddr') || DRIVER_REWRITE_TRIGGER.test(url)) {
        continue;
      }
      let driverHosts: string[];
      try {
        driverHosts = resolveWithDriver(url, env);
      } catch {
        // A URL the driver cannot parse connects nowhere, and the guard must refuse it too.
        expect(accepts(url, env), `${url} (driver rejects it)`).toBe(false);
        continue;
      }
      const ours = resolveConnectionHosts(new URL(url), processEnv(env));
      expect(ours, `${url} ${JSON.stringify(env)}`).toEqual(driverHosts);
      expect(accepts(url, env), `${url} ${JSON.stringify(env)} -> ${driverHosts.join('|')}`).toBe(
        driverHosts.every(isExactLocal),
      );
    }
  });

  it('never accepts a URL unless the driver would connect only to a local host', () => {
    // The safety property, independent of the exact resolver above: whenever the guard accepts,
    // the driver's own resolution must be local. Rewriting strings are refused outright.
    const urls = [...LOCAL_URLS, ...REMOTE_URLS];
    for (const url of urls) {
      if (!accepts(url)) {
        continue;
      }
      let driverHosts: string[];
      try {
        driverHosts = resolveWithDriver(url, {});
      } catch {
        throw new Error(`guard accepted a URL the driver rejects: ${url}`);
      }
      expect(driverHosts.every(isExactLocal), url).toBe(true);
    }
  });
});

function isExactLocal(host: string): boolean {
  return ['localhost', '127.0.0.1', '::1'].includes(host) || host.startsWith('/');
}

function processEnv(env: Record<string, string>): Readonly<Record<string, string | undefined>> {
  return { PGHOST: env['PGHOST'] };
}

function resolveWithDriver(url: string, env: Record<string, string>): string[] {
  const saved = process.env['PGHOST'];
  try {
    if (env['PGHOST'] === undefined) {
      delete process.env['PGHOST'];
    } else {
      process.env['PGHOST'] = env['PGHOST'];
    }
    return new ConnectionParameters(url).host.split(',');
  } finally {
    if (saved === undefined) {
      delete process.env['PGHOST'];
    } else {
      process.env['PGHOST'] = saved;
    }
  }
}
