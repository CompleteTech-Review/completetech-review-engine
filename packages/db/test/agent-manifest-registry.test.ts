import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { canonicalManifest } from '../src/agent-manifest-canonical.js';
import { createAgentManifestRegistry } from '../src/agent-manifest-registry.js';
import { runMigrations } from '../src/migrations.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

// Test-only ownership helper: preserve even falsy thrown values and all cleanup errors.
async function withFinalizers<T>(
  work: () => Promise<T>,
  cleanup: (errors: unknown[]) => Promise<void>,
): Promise<T> {
  let failed = false;
  let primary: unknown;
  let value!: T;
  const secondary: unknown[] = [];
  try {
    value = await work();
  } catch (error) {
    failed = true;
    primary = error;
  }
  try {
    await cleanup(secondary);
  } catch (error) {
    secondary.push(error);
  }
  if (failed || secondary.length)
    throw new AggregateError(
      failed ? [primary, ...secondary] : secondary,
      'owned work or cleanup failed',
    );
  return value;
}
async function cleanupStep(
  errors: unknown[],
  action: () => unknown | Promise<unknown>,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    errors.push(error);
  }
}

type PgState = { uncertain: boolean };
async function observeStore<T>(state: PgState, operation: () => Promise<T>): Promise<T> {
  if (state.uncertain) throw Error('prior registry cleanup uncertain');
  try {
    return await operation();
  } catch (error) {
    let safe = false;
    try {
      const e = error as { reason?: unknown; cleanupFailed?: unknown } | null;
      safe =
        !!e && (e.reason === 'conflict' || e.reason === 'unverified') && e.cleanupFailed === false;
    } catch {
      /* Inspection failure is uncertain. */
    }
    if (!safe) state.uncertain = true;
    throw error;
  }
}
async function privilegeScope(
  state: PgState,
  revoke: () => Promise<unknown>,
  work: () => Promise<void>,
  restore: () => Promise<unknown>,
): Promise<void> {
  await withFinalizers(
    async () => {
      try {
        await revoke();
      } catch (error) {
        state.uncertain = true;
        throw error;
      }
      await work();
    },
    async (errors) => {
      await cleanupStep(errors, restore);
      if (errors.length) state.uncertain = true;
    },
  );
}

async function inspectOnlyAfterReclaimed<T>(
  reclaimed: () => Promise<boolean>,
  inspect: () => Promise<T>,
): Promise<T> {
  if (!(await reclaimed())) throw Error('backend reclamation unverified');
  return inspect();
}

type NegativeDetails = {
  identity?: { pid: number; backend_start: string };
  stages: string[];
  checkoutCount: number;
};

// The adapter owns the client until identification succeeds; the journal survives store redaction.
function negativeWriterAdapter(pool: Pool, details: NegativeDetails, journal: unknown[]): Pool {
  return {
    connect: async () => {
      const client = await pool.connect();
      try {
        details.checkoutCount++;
        if (details.checkoutCount !== 1) throw Error('unexpected checkout');
        const self = await client.query(
          'SELECT pg_backend_pid() AS pid, backend_start::text AS backend_start FROM pg_stat_activity WHERE pid=pg_backend_pid()',
        );
        if (self.rows.length !== 1 || typeof self.rows[0].backend_start !== 'string')
          throw Error('backend identity unavailable');
        details.identity = self.rows[0] as { pid: number; backend_start: string };
        return {
          query: async (text: string, values?: unknown[]) => {
            const stage = text.startsWith('BEGIN')
              ? 'begin'
              : text.startsWith('INSERT')
                ? 'insert'
                : text.includes('FOR SHARE')
                  ? 'locked-readback'
                  : text === 'COMMIT'
                    ? 'commit'
                    : text === 'ROLLBACK'
                      ? 'rollback'
                      : 'unexpected';
            try {
              const result = await client.query(text, values);
              details.stages.push(`${stage}:ok`);
              return result;
            } catch (error) {
              const code = (error as { code?: unknown } | null)?.code;
              details.stages.push(`${stage}:${code === '42501' ? '42501' : 'other'}`);
              throw error;
            }
          },
          release: (error?: Error | boolean) => client.release(error),
        } as unknown as PoolClient;
      } catch (error) {
        journal.push(error);
        try {
          client.release(true);
        } catch (cleanup) {
          journal.push(cleanup);
          throw new AggregateError([error, cleanup], 'adapter checkout cleanup failed', {
            cause: cleanup,
          });
        }
        throw error;
      }
    },
  } as unknown as Pool;
}

async function withNegativePoolFinalizer(
  state: PgState,
  journal: unknown[],
  work: () => Promise<void>,
  end: () => Promise<void>,
): Promise<void> {
  await withFinalizers(work, async (errors) => {
    errors.push(...journal);
    if (journal.length) state.uncertain = true;
    await cleanupStep(errors, end);
    if (errors.length) state.uncertain = true;
  });
}

const example = () =>
  JSON.parse(
    readFileSync(
      new URL('../../../schemas/examples/agent-dedicated.v1.json', import.meta.url),
      'utf8',
    ),
  );

describe('trusted V1 manifest registry boundary', () => {
  it('retains falsy work failure and all injected cleanup failures', async () => {
    let caught: unknown;
    try {
      await withFinalizers(
        async () => {
          throw 0;
        },
        async (errors) => {
          await cleanupStep(errors, () => {
            throw new Error('cleanup-a');
          });
          await cleanupStep(errors, () => {
            throw new Error('cleanup-b');
          });
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AggregateError);
    expect((caught as AggregateError).errors).toHaveLength(3);
    expect((caught as AggregateError).errors[0]).toBe(0);
  });
  it('gates uncertain expected and unexpected store failures', async () => {
    for (const error of [
      { reason: 'conflict', cleanupFailed: true },
      { reason: 'unverified', cleanupFailed: true },
      new Error('unexpected'),
    ]) {
      const state = { uncertain: false };
      await expect(
        observeStore(state, async () => {
          throw error;
        }),
      ).rejects.toBe(error);
      expect(state.uncertain).toBe(true);
    }
  });
  it('restores after ambiguous revoke and retains restoration failure', async () => {
    const state = { uncertain: false };
    let applied = false;
    let restored = false;
    const primary = new Error('revoke response lost');
    const cleanup = new Error('restore failed');
    let caught: unknown;
    try {
      await privilegeScope(
        state,
        async () => {
          applied = true;
          throw primary;
        },
        async () => {},
        async () => {
          restored = true;
          throw cleanup;
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(applied).toBe(true);
    expect(restored).toBe(true);
    expect(state.uncertain).toBe(true);
    expect((caught as AggregateError).errors).toEqual([primary, cleanup]);
  });
  it('attempts restoration after ambiguous revoke even when restoration succeeds', async () => {
    const state = { uncertain: false };
    let restored = false;
    const primary = new Error('ambiguous revoke');
    let caught: unknown;
    try {
      await privilegeScope(
        state,
        async () => {
          throw primary;
        },
        async () => {},
        async () => {
          restored = true;
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(restored).toBe(true);
    expect(state.uncertain).toBe(true);
    expect((caught as AggregateError).errors).toEqual([primary]);
  });
  it('retains pre-handoff failures after store redaction and gates owner inspection', async () => {
    const primary = new Error('identify failed');
    const cleanup = new Error('release failed');
    const state = { uncertain: false };
    const journal: unknown[] = [];
    const details: NegativeDetails = { stages: [], checkoutCount: 0 };
    let ended = false;
    let inspected = false;
    const client = {
      query: async () => {
        throw primary;
      },
      release: (discard: unknown) => {
        expect(discard).toBe(true);
        throw cleanup;
      },
    } as unknown as PoolClient;
    const pool = { connect: async () => client } as unknown as Pool;
    const adapter = negativeWriterAdapter(pool, details, journal);
    const store = createAgentManifestRegistry(adapter, { schema: 'public', registrar: 'trusted' });
    let redacted: unknown;
    let caught: unknown;
    try {
      await withNegativePoolFinalizer(
        state,
        journal,
        async () => {
          try {
            await observeStore(state, () => store.register(example()));
          } catch (error) {
            redacted = error;
            throw error;
          }
        },
        async () => {
          ended = true;
        },
      );
      await inspectOnlyAfterReclaimed(
        async () => true,
        async () => {
          inspected = true;
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(redacted).toMatchObject({ reason: 'unavailable', cleanupFailed: false });
    expect(redacted).not.toBe(primary);
    expect((caught as AggregateError).errors).toEqual([redacted, primary, cleanup]);
    expect(state.uncertain).toBe(true);
    expect(ended).toBe(true);
    expect(inspected).toBe(false);
  });
  it('never inspects rows when owned-backend reclamation fails or is uncertain', async () => {
    for (const reclaimed of [
      async () => false,
      async () => {
        throw Error('inspection failed');
      },
    ]) {
      let inspected = false;
      await expect(
        inspectOnlyAfterReclaimed(reclaimed, async () => {
          inspected = true;
          return 0;
        }),
      ).rejects.toThrow();
      expect(inspected).toBe(false);
    }
  });
  it('snapshots before checkout and returns a separately frozen record', async () => {
    const input = example();
    const original = canonicalManifest(input);
    let provide!: (client: PoolClient) => void;
    const pool = {
      connect: () =>
        new Promise<PoolClient>((resolve) => {
          provide = resolve;
        }),
    } as unknown as Pool;
    const client = {
      query: async (sql: string) =>
        sql.startsWith('SELECT')
          ? {
              rows: [
                {
                  id: randomUUID(),
                  key: original.snapshot && input.key,
                  version: input.version,
                  name: input.name,
                  checksum: original.checksum,
                  document: JSON.parse(original.canonical),
                },
              ],
            }
          : { rows: [] },
      release: () => {},
    } as unknown as PoolClient;
    const store = createAgentManifestRegistry(pool, {
      schema: 'public',
      registrar: 'test-registrar',
    });
    const pending = store.register(input);
    input.budget.maxTurns = 99;
    provide(client);
    const result = await pending;
    expect(result.document.budget.maxTurns).toBe(4);
    expect(Object.isFrozen(result.document)).toBe(true);
    expect(Object.isFrozen(result.document.budget)).toBe(true);
  });
  it('loads each exact version after a later version is registered', async () => {
    const rows = new Map<string, Record<string, unknown>>();
    const client = {
      query: async (sql: string, values: unknown[] = []) => {
        if (sql.startsWith('INSERT')) {
          const [key, version, name, document, checksum] = values;
          const identity = `${key}:${version}`;
          if (!rows.has(identity))
            rows.set(identity, {
              id: randomUUID(),
              key,
              version,
              name,
              document: JSON.parse(document as string),
              checksum,
            });
          return { rows: [] };
        }
        if (sql.startsWith('SELECT')) {
          const exactSelect =
            /^SELECT\s+id\s*,\s*key\s*,\s*version\s*,\s*name\s*,\s*document\s*,\s*checksum\s+FROM\s+"public"\.agent_manifests\s+WHERE\s+key\s*=\s*\$1\s+AND\s+version\s*=\s*\$2(?:\s+FOR\s+SHARE)?\s*$/i;
          if (!exactSelect.test(sql.trim()) || values.length !== 2)
            throw new Error('Expected exact key and version selection');
          const row = rows.get(`${values[0]}:${values[1]}`);
          return { rows: row ? [row] : [] };
        }
        if (sql.startsWith('BEGIN') || sql === 'COMMIT') return { rows: [] };
        throw new Error('Unexpected fixture query');
      },
      release: () => {},
    } as unknown as PoolClient;
    const store = createAgentManifestRegistry({ connect: async () => client } as unknown as Pool, {
      schema: 'public',
      registrar: 'fixture',
    });
    const first = example();
    const newer = { ...example(), version: '2.0.0', name: 'Later fixture' };
    const registeredFirst = await store.register(first);
    // This reference models an earlier caller's saved exact label, not a persisted run.
    const earlierReference = { key: first.key, version: first.version };
    const registeredNewer = await store.register(newer);
    const loadedFirst = await store.load(earlierReference);
    const loadedNewer = await store.load({ key: newer.key, version: newer.version });

    await expect(
      client.query(
        'SELECT id,key,version,name,document,checksum FROM "public".agent_manifests WHERE key=$1',
        [first.key, first.version],
      ),
    ).rejects.toThrow('Expected exact key and version selection');
    expect(registeredFirst.id).not.toBe(registeredNewer.id);
    expect(loadedFirst).not.toBe(registeredFirst);
    expect(loadedFirst?.document).not.toBe(registeredFirst.document);
    expect(loadedNewer).not.toBe(registeredNewer);
    expect(loadedNewer?.document).not.toBe(registeredNewer.document);
    expect(Object.isFrozen(loadedFirst)).toBe(true);
    expect(Object.isFrozen(loadedNewer)).toBe(true);
    expect(loadedFirst).toEqual(registeredFirst);
    expect(loadedNewer).toEqual(registeredNewer);
    expect(loadedFirst?.checksum).toBe(canonicalManifest(first).checksum);
    expect(loadedNewer?.checksum).toBe(canonicalManifest(newer).checksum);
    expect(Object.isFrozen(loadedFirst?.document)).toBe(true);
    expect(Object.isFrozen(loadedFirst?.document.budget)).toBe(true);
    expect(Object.isFrozen(loadedNewer?.document)).toBe(true);
    expect(Object.isFrozen(loadedNewer?.document.budget)).toBe(true);
  });
  it('rejects invalid input before attempting database checkout', async () => {
    let calls = 0;
    const pool = {
      connect: async () => {
        calls++;
        throw Error('private');
      },
    } as unknown as Pool;
    const store = createAgentManifestRegistry(pool, { schema: 'public', registrar: 'trusted' });
    await expect(store.register({})).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(store.load({ key: '../bad', version: '1.0.0' })).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(calls).toBe(0);
  });
  it('fails closed on a stored name or checksum mismatch without leaking values', async () => {
    const input = example();
    const encoded = canonicalManifest(input);
    for (const field of ['id', 'key', 'version', 'name', 'checksum', 'document'] as const) {
      const row = {
        id: randomUUID(),
        key: input.key,
        version: input.version,
        name: input.name,
        document: input,
        checksum: encoded.checksum,
        [field]: 'private-value',
      };
      const client = {
        query: async () => ({ rows: [row] }),
        release: () => {},
      } as unknown as PoolClient;
      const fake = { connect: async () => client } as unknown as Pool;
      const store = createAgentManifestRegistry(fake, { schema: 'public', registrar: 'trusted' });
      const result = await store
        .load({ key: input.key, version: input.version })
        .catch((error: Error & { reason?: string }) => error);
      expect(result).toMatchObject({ reason: 'unverified' });
      expect(String(result)).not.toContain('private-value');
    }
  });
  it('keeps the primary reason and records rollback failure without leaking it', async () => {
    const input = example();
    const row = {
      id: randomUUID(),
      key: input.key,
      version: input.version,
      name: 'bad',
      document: input,
      checksum: '0'.repeat(64),
    };
    const client = {
      query: async (sql: string) => {
        if (sql === 'ROLLBACK') throw new Error('private rollback');
        return sql.startsWith('SELECT') ? { rows: [row] } : { rows: [] };
      },
      release: () => {},
    } as unknown as PoolClient;
    const store = createAgentManifestRegistry({ connect: async () => client } as unknown as Pool, {
      schema: 'public',
      registrar: 'trusted',
    });
    const result = await store.register(input).catch((error: Error & { reason?: string }) => error);
    expect(result).toMatchObject({ reason: 'unverified', cleanupFailed: true });
    expect(String(result)).not.toContain('private rollback');
  });

  it('rejects invalid constructor options without coercion', () => {
    const fake = {
      connect: async () => {
        throw Error('not reached');
      },
    } as unknown as Pool;
    for (const options of [
      null,
      undefined,
      { schema: undefined, registrar: 'trusted' },
      { schema: {}, registrar: 'trusted' },
    ])
      expect(() => createAgentManifestRegistry(fake, options as never)).toThrow('invalid_input');
  });
  it('rejects registrar ASCII control boundaries and accepts adjacent printable characters', () => {
    const fake = {
      connect: async () => {
        throw Error('not reached');
      },
    } as unknown as Pool;
    for (const code of [0, 1, 31, 127])
      expect(() =>
        createAgentManifestRegistry(fake, {
          schema: 'public',
          registrar: `x${String.fromCharCode(code)}y`,
        }),
      ).toThrow('invalid_input');
    for (const code of [32, 126, 128])
      expect(() =>
        createAgentManifestRegistry(fake, {
          schema: 'public',
          registrar: `x${String.fromCharCode(code)}y`,
        }),
      ).not.toThrow();
  });
  it('treats commit failure as uncertain and discards without leaking the driver error', async () => {
    const input = example();
    const v = canonicalManifest(input);
    let discarded: unknown;
    const row = {
      id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      key: input.key,
      version: input.version,
      name: input.name,
      checksum: v.checksum,
      document: input,
    };
    const client = {
      query: async (sql: string) => {
        if (sql === 'COMMIT') throw Error('private commit');
        return sql.startsWith('SELECT') ? { rows: [row] } : { rows: [] };
      },
      release: (value: unknown) => {
        discarded = value;
      },
    } as unknown as PoolClient;
    const store = createAgentManifestRegistry({ connect: async () => client } as unknown as Pool, {
      schema: 'public',
      registrar: 'trusted',
    });
    const result = await store.register(input).catch((error: Error) => error);
    expect(result).toMatchObject({ reason: 'unavailable' });
    expect(String(result)).not.toContain('private commit');
    expect(discarded).toBe(true);
  });

  it('redacts checkout, query and release failures', async () => {
    const input = example();
    const v = canonicalManifest(input);
    const row = {
      id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      key: input.key,
      version: input.version,
      name: input.name,
      checksum: v.checksum,
      document: input,
    };
    for (const phase of ['checkout', 'query', 'release'] as const) {
      let discarded: unknown;
      const client = {
        query: async (sql: string) => {
          if (phase === 'query' && sql.startsWith('SELECT')) throw Error('private-query');
          return sql.startsWith('SELECT') ? { rows: [row] } : { rows: [] };
        },
        release: (value: unknown) => {
          discarded = value;
          if (phase === 'release') throw Error('private-release');
        },
      } as unknown as PoolClient;
      const fake = {
        connect: async () => {
          if (phase === 'checkout') throw Error('private-checkout');
          return client;
        },
      } as unknown as Pool;
      const store = createAgentManifestRegistry(fake, { schema: 'public', registrar: 'trusted' });
      const error = await store.register(input).catch((e: Error) => e);
      expect(error).toMatchObject({ reason: 'unavailable' });
      expect(String(error)).not.toContain('private-');
      if (phase === 'query') expect(discarded).toBe(true);
      if (phase === 'release') expect(error).toMatchObject({ cleanupFailed: true });
    }
  });
});

describe.skipIf(!process.env['CTR_FIXTURE_TESTS'])(
  'global V1 registry on disposable PostgreSQL',
  () => {
    let fixture: DisposablePostgres;
    let pool: Pool;
    let schema: string;
    const state: PgState = { uncertain: false };
    beforeEach(() => {
      if (state.uncertain) throw Error('prior registry cleanup uncertain');
    });
    const observedStore = (p: Pool) => {
      const store = createAgentManifestRegistry(p, { schema, registrar: 'fixture-server' });
      return {
        register: (input: unknown) => observeStore(state, () => store.register(input)),
        load: (ref: { key: string; version: string }) => observeStore(state, () => store.load(ref)),
      };
    };
    const role = `registry_${randomUUID().replaceAll('-', '')}`;
    const password = randomUUID();
    beforeAll(async () => {
      fixture = await startDisposablePostgres();
      schema = fixture.schema;
      await runMigrations(fixture.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });
      await fixture.admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
      await fixture.admin.query(`GRANT SELECT, INSERT ON "${schema}".agent_manifests TO "${role}"`);
      await fixture.admin.query(`GRANT UPDATE (id) ON "${schema}".agent_manifests TO "${role}"`);
      pool = new Pool({
        ...fixture.worker.options,
        user: role,
        password,
        max: 3,
        connectionTimeoutMillis: 1000,
      });
    }, 30000);
    afterAll(async () => {
      await withFinalizers(
        async () => {},
        async (errors) => {
          await cleanupStep(errors, () => pool?.end());
          await cleanupStep(errors, () => fixture?.close());
        },
      );
    });
    it('registers and reads exact identity, converges and rejects different content', async () => {
      const store = observedStore(pool);
      const input = example();
      input.key = 'registry-example';
      const outcomes = await Promise.allSettled([store.register(input), store.register(input)]);
      const failures = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
      );
      if (failures.length) {
        state.uncertain = true;
        throw new AggregateError(
          failures.map((failure) => failure.reason),
          'registrations failed',
        );
      }
      const first = (
        outcomes[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof store.register>>>
      ).value;
      const second = (
        outcomes[1] as PromiseFulfilledResult<Awaited<ReturnType<typeof store.register>>>
      ).value;
      expect(first.id).toBe(second.id);
      expect((await store.load({ key: input.key, version: input.version }))?.id).toBe(first.id);
      await expect(store.register({ ...input, name: 'Different' })).rejects.toMatchObject({
        reason: 'conflict',
        cleanupFailed: false,
      });
      const rows = await fixture.admin.query(
        `SELECT count(*)::int AS n FROM "${schema}".agent_manifests WHERE key=$1 AND version=$2`,
        [input.key, input.version],
      );
      expect(rows.rows[0].n).toBe(1);
    });
    it('roundtrips canonical JSONB with Unicode and sorted numeric map keys', async () => {
      const store = observedStore(pool);
      const input = example();
      input.key = 'registry-unicode';
      input.name = 'é😀';
      input.severityMap = { '2': 'low', '10': 'high', 'security/no-eval': 'blocker' };
      const expected = canonicalManifest(input);
      const record = await store.register(input);
      const loaded = await store.load({ key: input.key, version: input.version });
      expect(record.checksum).toBe(expected.checksum);
      expect(canonicalManifest(loaded?.document).canonical).toBe(expected.canonical);
    });
    it('refuses corrupt, legacy-checksum or name-mismatched rows', async () => {
      const store = observedStore(pool);
      const input = example();
      input.key = 'registry-legacy';
      await fixture.admin.query(
        `INSERT INTO "${schema}".agent_manifests(key,version,name,document,checksum,created_by) VALUES($1,$2,$3,$4::jsonb,$5,'fixture')`,
        [input.key, input.version, 'wrong name', JSON.stringify(input), '0'.repeat(64)],
      );
      await expect(store.load({ key: input.key, version: input.version })).rejects.toMatchObject({
        reason: 'unverified',
        cleanupFailed: false,
      });
      await expect(store.register(input)).rejects.toMatchObject({
        reason: 'unverified',
        cleanupFailed: false,
      });
    });
    it.each([false, true])(
      'observes overlapping fresh registrations (different=%s)',
      async (different) => {
        const input = example();
        input.key = `registry-race-${randomUUID()}`;
        const other = different ? { ...input, name: 'Different' } : input;
        let release!: () => void;
        let firstPid!: (pid: number) => void;
        let secondPid!: (pid: number) => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const firstReady = new Promise<number>((resolve) => {
          firstPid = resolve;
        });
        const secondReady = new Promise<number>((resolve) => {
          secondPid = resolve;
        });
        let firstInserted!: () => void;
        const inserted = new Promise<void>((resolve) => {
          firstInserted = resolve;
        });
        const wrap = (first: boolean) =>
          ({
            connect: async () => {
              const client = await pool.connect();
              return {
                query: async (text: string, values?: unknown[]) => {
                  const result = await client.query(text, values);
                  if (text.startsWith('BEGIN')) {
                    const pid = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
                    if (first) firstPid(pid);
                    else secondPid(pid);
                  }
                  if (first && text.startsWith('INSERT')) {
                    firstInserted();
                    await gate;
                  }
                  return result;
                },
                release: (error?: Error | boolean) => client.release(error),
              } as unknown as PoolClient;
            },
          }) as unknown as Pool;
        const first = observedStore(wrap(true)).register(input);
        const firstObserved = first.then(
          () => undefined,
          () => undefined,
        );
        let second: Promise<unknown> | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let results: PromiseSettledResult<unknown>[] = [];
        await withFinalizers(
          async () => {
            const firstId = await Promise.race([
              firstReady,
              firstObserved.then(() => {
                throw Error('first ended before readiness');
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(Error('first barrier timeout')), 3000);
              }),
            ]);
            if (timer) clearTimeout(timer);
            await Promise.race([
              inserted,
              firstObserved.then(() => {
                throw Error('first ended before insert');
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(Error('insert barrier timeout')), 3000);
              }),
            ]);
            if (timer) clearTimeout(timer);
            second = observedStore(wrap(false)).register(other);
            const secondObserved = second.then(
              () => undefined,
              () => undefined,
            );
            const secondId = await Promise.race([
              secondReady,
              secondObserved.then(() => {
                throw Error('second ended before readiness');
              }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(Error('second barrier timeout')), 3000);
              }),
            ]);
            if (timer) clearTimeout(timer);
            const admin = await fixture.admin.connect();
            await withFinalizers(
              async () => {
                await admin.query("SET statement_timeout='500ms'");
                const deadline = Date.now() + 3000;
                let blocked = false;
                let ended = false;
                void secondObserved.then(() => {
                  ended = true;
                });
                while (!blocked && Date.now() < deadline && !ended) {
                  blocked = (
                    await admin.query(
                      'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked',
                      [firstId, secondId],
                    )
                  ).rows[0].blocked;
                  if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
                }
                expect(ended).toBe(false);
                expect(blocked).toBe(true);
              },
              async (errors) => {
                await cleanupStep(errors, () => admin.release(true));
                if (errors.length) state.uncertain = true;
              },
            );
          },
          async (errors) => {
            if (timer) clearTimeout(timer);
            release();
            results = await Promise.allSettled(second ? [first, second] : [first]);
            results.forEach((result, index) => {
              if (result.status === 'rejected') {
                const e = result.reason as { reason?: string; cleanupFailed?: boolean } | null;
                if (!(
                  index === 1 &&
                  different &&
                  e?.reason === 'conflict' &&
                  e.cleanupFailed === false
                ))
                  errors.push(result.reason);
              }
            });
            if (errors.length) state.uncertain = true;
          },
        );
        expect(results).toHaveLength(2);
        expect(results[0]?.status).toBe('fulfilled');
        if (different)
          expect(results[1]).toMatchObject({
            status: 'rejected',
            reason: { reason: 'conflict', cleanupFailed: false },
          });
        else {
          expect(results[1]?.status).toBe('fulfilled');
          if (results[0]?.status === 'fulfilled' && results[1]?.status === 'fulfilled')
            expect((results[1].value as { id: string }).id).toBe(
              (results[0].value as { id: string }).id,
            );
        }
        expect(
          (
            await fixture.admin.query(
              `SELECT count(*)::int AS n FROM "${schema}".agent_manifests WHERE key=$1`,
              [input.key],
            )
          ).rows[0].n,
        ).toBe(1);
      },
      15000,
    );
    it('holds the store readback lock through commit on a verified replay', async () => {
      const input = example();
      input.key = 'registry-lock';
      const initial = observedStore(pool);
      const record = await initial.register(input);
      let release!: () => void;
      let ready!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const wrapped = {
        connect: async () => {
          const client = await pool.connect();
          return {
            query: async (text: string, values?: unknown[]) => {
              const result = await client.query(text, values);
              if (text.includes('FOR SHARE')) {
                ready();
                await gate;
              }
              return result;
            },
            release: (error?: Error | boolean) => client.release(error),
          } as unknown as PoolClient;
        },
      } as unknown as Pool;
      const pending = observedStore(wrapped).register(input);
      const observed = pending.then(
        () => undefined,
        () => undefined,
      );
      let timer: ReturnType<typeof setTimeout> | undefined;
      let result: PromiseSettledResult<Awaited<typeof pending>> | undefined;
      await withFinalizers(
        async () => {
          await Promise.race([
            entered,
            observed.then(() => {
              throw Error('store finished before lock barrier');
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(Error('lock barrier timed out')), 3000);
            }),
          ]);
          if (timer) clearTimeout(timer);
          const writer = await fixture.admin.connect();
          await withFinalizers(
            async () => {
              await writer.query('BEGIN');
              await writer.query("SET LOCAL lock_timeout='500ms'");
              await writer.query("SET LOCAL statement_timeout='1500ms'");
              await expect(
                writer.query(`UPDATE "${schema}".agent_manifests SET name=name WHERE id=$1`, [
                  record.id,
                ]),
              ).rejects.toMatchObject({ code: '55P03' });
              await writer.query('ROLLBACK');
              release();
              result = (await Promise.allSettled([pending]))[0];
              expect(result).toMatchObject({ status: 'fulfilled', value: { id: record.id } });
              await writer.query('BEGIN');
              await writer.query("SET LOCAL lock_timeout='500ms'");
              await writer.query("SET LOCAL statement_timeout='1500ms'");
              await writer.query(`UPDATE "${schema}".agent_manifests SET name=name WHERE id=$1`, [
                record.id,
              ]);
              await writer.query('COMMIT');
            },
            async (errors) => {
              await cleanupStep(errors, () => writer.query('ROLLBACK'));
              await cleanupStep(errors, () => writer.release(true));
              if (errors.length) state.uncertain = true;
            },
          );
        },
        async (errors) => {
          if (timer) clearTimeout(timer);
          release();
          const settled = (await Promise.allSettled([pending]))[0];
          if (settled?.status === 'rejected') errors.push(settled.reason);
          if (errors.length) state.uncertain = true;
        },
      );
    });

    // Last PG test: expected unavailable leaves the state gated; only restoration and teardown follow.
    it('permits SELECT-only loads and requires UPDATE for locked registration', async () => {
      const store = observedStore(pool);
      const existing = example();
      existing.key = 'registry-priv-existing';
      const registered = await store.register(existing);
      await privilegeScope(
        state,
        () =>
          fixture.admin.query(
            `REVOKE INSERT, UPDATE (id) ON "${schema}".agent_manifests FROM "${role}"`,
          ),
        async () => {
          expect((await store.load({ key: existing.key, version: existing.version }))?.id).toBe(
            registered.id,
          );
        },
        () =>
          fixture.admin.query(
            `GRANT INSERT, UPDATE (id) ON "${schema}".agent_manifests TO "${role}"`,
          ),
      );
      const fresh = { ...existing, key: `registry-priv-${randomUUID()}` };
      const initial = await fixture.admin.query(
        `SELECT count(*)::int AS n FROM "${schema}".agent_manifests WHERE key=$1 AND version=$2`,
        [fresh.key, fresh.version],
      );
      expect(initial.rows[0].n).toBe(0);
      const negativePool = new Pool({
        ...fixture.worker.options,
        user: role,
        password,
        max: 1,
        connectionTimeoutMillis: 1000,
      });
      const details: NegativeDetails = { stages: [], checkoutCount: 0 };
      const journal: unknown[] = [];
      const adapter = negativeWriterAdapter(negativePool, details, journal);
      let poolEnded = false;
      await withNegativePoolFinalizer(
        state,
        journal,
        async () => {
          await privilegeScope(
            state,
            () =>
              fixture.admin.query(
                `REVOKE UPDATE (id) ON "${schema}".agent_manifests FROM "${role}"`,
              ),
            async () => {
              const permissions = await fixture.admin.query(
                `SELECT has_table_privilege($1,$2,'SELECT') AS can_select, has_table_privilege($1,$2,'INSERT') AS can_insert, has_any_column_privilege($1,$2,'UPDATE') AS can_update`,
                [role, `"${schema}".agent_manifests`],
              );
              expect(permissions.rows).toEqual([
                { can_select: true, can_insert: true, can_update: false },
              ]);
              const negative = observedStore(adapter);
              await expect(negative.register(fresh)).rejects.toMatchObject({
                reason: 'unavailable',
                cleanupFailed: false,
              });
              expect(state.uncertain).toBe(true);
              expect(details.checkoutCount).toBe(1);
              expect(details.stages).toEqual([
                'begin:ok',
                'insert:ok',
                'locked-readback:42501',
                'rollback:ok',
              ]);
            },
            () =>
              fixture.admin.query(`GRANT UPDATE (id) ON "${schema}".agent_manifests TO "${role}"`),
          );
        },
        async () => {
          await negativePool.end();
          poolEnded = true;
        },
      );
      if (!poolEnded || !details.identity) throw Error('backend reclamation unverified');
      const captured = details.identity;
      const owner = await fixture.admin.connect();
      await withFinalizers(
        async () => {
          await owner.query('BEGIN');
          await owner.query("SET LOCAL statement_timeout='1500ms'");
          await owner.query("SET LOCAL lock_timeout='500ms'");
          const deadline = Date.now() + 3000;
          let gone = false;
          while (Date.now() < deadline && !gone) {
            const active = await owner.query(
              'SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid=$1 AND backend_start::text=$2',
              [captured.pid, captured.backend_start],
            );
            gone = active.rows[0].n === 0;
            if (!gone) await new Promise((resolve) => setTimeout(resolve, 20));
          }
          await inspectOnlyAfterReclaimed(
            async () => gone,
            async () => {
              const restored = await owner.query(
                `SELECT has_column_privilege($1,$2,'id','UPDATE') AS restored`,
                [role, `"${schema}".agent_manifests`],
              );
              expect(restored.rows[0].restored).toBe(true);
              const count = await owner.query(
                `SELECT count(*)::int AS n FROM "${schema}".agent_manifests WHERE key=$1 AND version=$2`,
                [fresh.key, fresh.version],
              );
              expect(count.rows[0].n).toBe(0);
            },
          );
          await owner.query('COMMIT');
        },
        async (errors) => {
          await cleanupStep(errors, () => owner.query('ROLLBACK'));
          await cleanupStep(errors, () => owner.release(true));
          if (errors.length) state.uncertain = true;
        },
      );
    });
  },
);
