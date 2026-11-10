import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { assertLocalFixtureDatabase } from '../src/fixtures/load-args.js';

// Pure guard checks. Each refused URL carries a password marker; no refusal may print it.
const SECRET = 'do-not-print-this-password';
const require = createRequire(import.meta.url);
// node-postgres' own resolver, so the guard is checked against the driver it protects.
const ConnectionParameters = require('pg/lib/connection-parameters.js') as new (config: string) => {
  host: string;
};

const LOCAL_ENV = {} as Readonly<Record<string, string | undefined>>;

function accepts(
  url: string,
  env: Readonly<Record<string, string | undefined>> = LOCAL_ENV,
): boolean {
  try {
    assertLocalFixtureDatabase(url, env);
    return true;
  } catch {
    return false;
  }
}

function refusalMessage(
  url: string,
  env: Readonly<Record<string, string | undefined>> = LOCAL_ENV,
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
  // An empty host parameter falls through to the URL hostname, as node-postgres does.
  'postgres://ctr@localhost/ctr?host=',
  // No host at all: node-postgres connects to localhost.
  'postgres:///ctr',
];

const REMOTE_URLS = [
  `postgres://ctr:${SECRET}@db.example.com:5432/ctr`,
  `postgres://ctr:${SECRET}@localhost/ctr?host=db.example.com`,
  `postgres://ctr:${SECRET}@localhost/ctr?host=/tmp/sock,db.example.com`,
  `postgres://ctr:${SECRET}@localhost/ctr?hostaddr=10.0.0.5`,
  `postgres://ctr:${SECRET}@LOCALHOST/ctr`,
  `postgres://ctr:${SECRET}@127.0.0.2/ctr`,
  `postgres://ctr:${SECRET}@localhost.example.com/ctr`,
  `postgres://ctr:${SECRET}@%ZZ/ctr`,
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

  it('refuses a remote PGHOST or PGHOSTADDR that node-postgres would use', () => {
    expect(accepts('postgres:///ctr', { PGHOST: 'db.example.com' })).toBe(false);
    expect(accepts('postgres:///ctr', { PGHOST: `/var/run/postgresql,db.example.com` })).toBe(
      false,
    );
    expect(accepts('postgres://ctr@localhost/ctr', { PGHOSTADDR: '10.0.0.5' })).toBe(false);
    // A URL host overrides PGHOST, so PGHOST matters only when the URL has no host.
    expect(accepts(`postgres://ctr:${SECRET}@localhost/ctr`, { PGHOST: 'db.example.com' })).toBe(
      true,
    );
    const message = refusalMessage(`postgres://ctr:${SECRET}@/ctr`, {
      PGHOST: 'db.example.com',
    });
    expect(message).not.toContain('db.example.com');
    expect(message).not.toContain(SECRET);
  });

  it('refuses production, missing, malformed and non-PostgreSQL connection strings', () => {
    expect(refusalMessage('postgres://ctr:ctr@localhost/ctr', { NODE_ENV: 'production' })).toMatch(
      /NODE_ENV is production/,
    );
    expect(refusalMessage('')).toMatch(/DATABASE_URL is required/);
    expect(refusalMessage(`not a url ${SECRET}`)).toMatch(/not a valid PostgreSQL connection URL/);
    expect(refusalMessage(`not a url ${SECRET}`)).not.toContain(SECRET);
    expect(refusalMessage('mysql://ctr@localhost/ctr')).toMatch(/scheme/);
    expect(refusalMessage('socket://localhost/ctr')).toMatch(/scheme/);
  });

  it('agrees with node-postgres on which hosts it would connect to, across the corpus', () => {
    const corpus: [string, Record<string, string>][] = [
      ...LOCAL_URLS.map((url): [string, Record<string, string>] => [url, {}]),
      ...REMOTE_URLS.map((url): [string, Record<string, string>] => [url, {}]),
      ['postgres:///ctr', { PGHOST: '/var/run/postgresql' }],
      ['postgres:///ctr', { PGHOST: 'db.example.com' }],
      ['postgres:///ctr', { PGHOST: '' }],
      ['postgres://ctr@localhost/ctr?host=db.example.com', { PGHOST: '/tmp' }],
      ['postgres://ctr@db.example.com/ctr?host=localhost', { PGHOST: 'db.example.com' }],
    ];
    for (const [url, env] of corpus) {
      // `hostaddr` is refused even though the driver ignores it, a deliberate extra margin
      // that is covered by the refusal tests above, not by this equivalence.
      if (url.includes('hostaddr')) {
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
      const driverIsLocal = driverHosts.every(isExactLocal);
      expect(accepts(url, env), `${url} ${JSON.stringify(env)} -> ${driverHosts.join('|')}`).toBe(
        driverIsLocal,
      );
    }
  });
});

function isExactLocal(host: string): boolean {
  return ['localhost', '127.0.0.1', '::1'].includes(host) || host.startsWith('/');
}

function resolveWithDriver(url: string, env: Record<string, string>): string[] {
  const saved = process.env['PGHOST'];
  try {
    if (env['PGHOST'] === undefined) {
      delete process.env['PGHOST'];
    } else {
      process.env['PGHOST'] = env['PGHOST'];
    }
    // A remote hostaddr is refused by the guard even though the driver ignores it, so the
    // comparison covers only the host node-postgres actually uses.
    return new ConnectionParameters(url).host.split(',');
  } finally {
    if (saved === undefined) {
      delete process.env['PGHOST'];
    } else {
      process.env['PGHOST'] = saved;
    }
  }
}
