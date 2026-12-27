import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { openTenantDatabase } from '../src/tenant-database.js';

const connect = vi.hoisted(() => vi.fn());
vi.mock('pg', () => ({
  Pool: class extends EventEmitter {
    connect = connect;
    async end() {}
  },
}));

describe('tenant transactions with a promise-based pool', () => {
  const tenant = '00000000-0000-4000-8000-000000000001';

  it('rejects tracked transactions before checkout when setup cannot be observed', async () => {
    const database = openTenantDatabase({ connectionString: 'postgresql://example.invalid/test' });
    const operation = vi.fn(async () => 'done');
    let completion: Promise<void> | undefined;
    connect.mockClear();
    try {
      await expect(
        database.transaction(tenant, operation, undefined, (pending) => {
          completion = pending;
        }),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(completion).resolves.toBeUndefined();
      expect(connect).not.toHaveBeenCalled();
      expect(operation).not.toHaveBeenCalled();
    } finally {
      await database.close();
    }
  });

  it('recovers from a rejected checkout and releases the next client after commit', async () => {
    const database = openTenantDatabase({
      connectionString: 'postgresql://example.invalid/test',
      transactionTimeoutMs: 500,
    });
    const client = Object.assign(new EventEmitter(), {
      query: vi.fn(async (sql: string) => ({
        command: sql === 'COMMIT' ? 'COMMIT' : 'SELECT',
        rows: sql.startsWith('WITH protected AS') ? [{ safe: true }] : [],
      })),
      release: vi.fn(),
    });
    connect
      .mockClear()
      .mockRejectedValueOnce(new Error('checkout failed'))
      .mockResolvedValueOnce(client);
    const operation = vi.fn(async () => 'done');
    try {
      await expect(database.transaction(tenant, operation)).rejects.toMatchObject({
        reason: 'unavailable',
      });
      expect(operation).not.toHaveBeenCalled();
      await expect(database.transaction(tenant, operation)).resolves.toBe('done');
      expect(connect).toHaveBeenCalledTimes(2);
      expect(client.query).toHaveBeenCalledWith('COMMIT', undefined);
      expect(client.release).toHaveBeenCalledExactlyOnceWith(false);
    } finally {
      await database.close();
    }
  });
});

const esmFakePgProbe = String.raw`
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const mode = process.argv[1];
const state = { poolOptions: [], connects: 0, releases: [] };
globalThis[Symbol.for('ctr-test-fake-pg-state')] = state;

const commonBody = String.raw\`
import { EventEmitter } from 'node:events';
const state = globalThis[Symbol.for('ctr-test-fake-pg-state')];
class FakeClient extends EventEmitter {
  async query(sql) {
    if (sql.includes('WITH protected AS')) {
      return { rows: [{ safe: true }], rowCount: 1, command: 'SELECT', fields: [] };
    }
    return { rows: [], rowCount: 1, command: sql === 'COMMIT' ? 'COMMIT' : 'SELECT', fields: [] };
  }
  release(discard) {
    state.releases.push(discard);
  }
}
class Pool extends EventEmitter {
  constructor(options) {
    super();
    state.poolOptions.push(options);
  }
  async connect() {
    state.connects += 1;
    return new FakeClient();
  }
  async end() {}
}
\`;

const moduleExports = {
  'pool-only': 'export { Pool }; export default { Pool };',
  'undefined-client': 'export const Client = undefined; export { Pool }; export default { Pool };',
  'non-constructible-client': 'export const Client = () => {}; export { Pool }; export default { Pool };',
  'default-only': 'export default { Pool };',
};

const fakeSource = commonBody + '\n' + moduleExports[mode];
const transportUrl = 'data:text/javascript,' + encodeURIComponent(fakeSource);
registerHooks({
  resolve(specifier, context, next) {
    return specifier === 'pg' ? { url: transportUrl, shortCircuit: true } : next(specifier, context);
  },
});

const { openTenantDatabase, TenantDatabaseError } = await import(process.env.CTR_TEST_TENANT_DB_SOURCE);
const tenant = '00000000-0000-4000-8000-000000000001';
const database = openTenantDatabase({
  connectionString: 'postgresql://example.invalid/test',
  transactionTimeoutMs: 500,
});
try {
  assert.equal(state.poolOptions.length, 1);
  assert.equal(Object.hasOwn(state.poolOptions[0], 'Client'), false);

  let completion;
  await assert.rejects(
    database.transaction(tenant, async () => 'never', undefined, (pending) => {
      completion = pending;
    }),
    (error) => error instanceof TenantDatabaseError && error.reason === 'unavailable',
  );
  assert.ok(completion instanceof Promise);
  await completion;
  assert.equal(state.connects, 0);

  const value = await database.transaction(tenant, async () => 'ok');
  assert.equal(value, 'ok');
  assert.equal(state.connects, 1);
  assert.deepEqual(state.releases, [false]);
} finally {
  await database.close();
}
process.stdout.write(JSON.stringify({ mode, ok: true }) + '\n');
`.replaceAll('\\`', '`');

async function runEsmFakePgProbe(
  mode: 'pool-only' | 'undefined-client' | 'non-constructible-client' | 'default-only',
) {
  return promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '--eval', esmFakePgProbe, '--', mode],
    {
      env: {
        ...process.env,
        CTR_TEST_TENANT_DB_SOURCE: new URL('../src/tenant-database.ts', import.meta.url).href,
      },
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      timeout: 10000,
      maxBuffer: 64000,
    },
  );
}

describe('tenant database under native ESM fake pg transports', () => {
  it.each(['pool-only', 'undefined-client', 'non-constructible-client', 'default-only'] as const)(
    'loads and runs ordinary transactions with %s fake pg module without passing Client',
    async (mode) => {
      const result = await runEsmFakePgProbe(mode);
      expect(JSON.parse(result.stdout)).toEqual({ mode, ok: true });
      expect(result.stderr).toBe('');
    },
    15000,
  );
});
