import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import dns from 'node:dns';
import { once } from 'node:events';
import { createServer, type LookupFunction, type Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createModelRegistryStore,
  registryProviderFingerprint,
  type ModelRegistryStore,
  type RegistryConnectionInput,
  type RegistryModelInput,
} from '../src/model-registry.js';
import { runMigrations } from '../src/migrations.js';
import {
  openTenantDatabase,
  TenantDatabaseError,
  type TenantDatabase,
} from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import { simulateTenantPool } from './support/simulated-tenant-pool.mjs';

const tenantA = randomUUID();
const tenantB = randomUUID();
const connection: RegistryConnectionInput = {
  id: randomUUID(),
  version: 1,
  providerId: 'mock',
  endpointOrigin: 'mock://local',
  vaultReference: 'vault://local/mock',
};
const model: RegistryModelInput = {
  id: randomUUID(),
  version: 1,
  connectionId: connection.id,
  connectionVersion: 1,
  modelAlias: 'review-small',
  capabilities: { streaming: true, structuredOutput: true },
  contextWindow: 8192,
  maxOutputTokens: 1024,
  promptCompatibility: 'ctr-review/v1',
};
const modelRef = { modelId: model.id, modelVersion: model.version };
const unused: TenantDatabase = {
  transaction: async () => {
    throw new Error('database must not be reached');
  },
  close: async () => {},
};

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

describe('model registry validation without services', () => {
  const store = createModelRegistryStore(unused);
  it('serializes the mock model capability metadata using the documented registry fields', async () => {
    const queryResult: QueryResult = {
      command: 'SELECT',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: [
        {
          connection: {
            id: connection.id,
            version: connection.version,
            provider_id: connection.providerId,
            endpoint_origin: connection.endpointOrigin,
            vault_reference: connection.vaultReference,
            provider_fingerprint: registryProviderFingerprint('mock'),
            enabled: false,
            revoked: false,
          },
          model: {
            id: model.id,
            version: model.version,
            connection_id: model.connectionId,
            connection_version: model.connectionVersion,
            model_alias: model.modelAlias,
            streaming: model.capabilities.streaming,
            structured_output: model.capabilities.structuredOutput,
            context_window: model.contextWindow,
            max_output_tokens: model.maxOutputTokens,
            prompt_compatibility: model.promptCompatibility,
            enabled: false,
            health_status: 'unknown',
            checked_at: null,
            valid_until: null,
          },
          activation_review: null,
        },
      ],
    };
    const registry = createModelRegistryStore({
      ...unused,
      transaction: async (tenantId, operation) => {
        expect(tenantId).toBe(tenantA);
        return operation({
          async query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
            expect(sql.trimStart()).toMatch(/^SELECT\b/);
            expect(values).toEqual([tenantA, model.id, model.version]);
            return queryResult as QueryResult<R>;
          },
        });
      },
    });

    const selection = await registry.getSelection(tenantA, modelRef);
    expect(selection?.connection.providerId).toBe('mock');
    const serializedModel: unknown = JSON.parse(JSON.stringify(selection?.model));
    expect(serializedModel).toEqual({
      id: model.id,
      version: model.version,
      connectionId: connection.id,
      connectionVersion: connection.version,
      modelAlias: model.modelAlias,
      capabilities: { streaming: true, structuredOutput: true },
      contextWindow: 8192,
      maxOutputTokens: 1024,
      promptCompatibility: 'ctr-review/v1',
      enabled: false,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    });
  });

  it('derives fixed vendor identity independently of models or accounts', () => {
    expect(registryProviderFingerprint('mock')).toBe(
      'sha256:ac8d6c8cbb6a877f3d3be7649d020b136100d04638d5ff730217cc09456f62c5',
    );
    expect(registryProviderFingerprint('openai')).not.toBe(
      registryProviderFingerprint('anthropic'),
    );
    expect(() => registryProviderFingerprint('unverified' as 'mock')).toThrow('invalid_input');
  });
  it.each([
    { ...connection, apiKey: 'not-a-reference' },
    { ...connection, vaultReference: 'sk-raw-secret' },
    { ...connection, vaultReference: 'vault://bad?secret=raw' },
    { ...connection, endpointOrigin: 'https://api.openai.com/steal' },
    { ...connection, providerId: '__proto__' },
    { ...connection, version: 1.5 },
    { ...connection, version: 2_147_483_648 },
  ])('rejects invalid connection shape before DB access', async (value) => {
    await expect(
      store.registerConnection(tenantA, value as RegistryConnectionInput),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
  });
  it.each([
    { ...model, modelAlias: ' padded ' },
    { ...model, modelAlias: 'bad\nmodel' },
    { ...model, capabilities: { streaming: true } },
    { ...model, contextWindow: 0 },
    { ...model, maxOutputTokens: 8193 },
    { ...model, promptCompatibility: 'unverified-vendor-prompt' },
  ])('rejects invalid model shape before DB access', async (value) => {
    await expect(store.registerModel(tenantA, value as RegistryModelInput)).rejects.toMatchObject({
      reason: 'invalid_input',
    });
  });
  it('rejects unknown references/unsafe health bounds and malformed tenant', async () => {
    await expect(
      store.getSelection(tenantA, { modelId: model.id, modelVersion: 0 }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(store.registerConnection('bad-tenant', connection)).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    const checkedAt = new Date().toISOString();
    await expect(
      store.recordHealth(tenantA, {
        ...modelRef,
        status: 'healthy',
        checkedAt,
        validUntil: new Date(Date.parse(checkedAt) + 300_001).toISOString(),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(
      store.recordHealth(tenantA, {
        ...modelRef,
        status: 'healthy',
        checkedAt: 'yesterday',
        validUntil: checkedAt,
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    const future = Date.now() + 60_000;
    await expect(
      store.recordHealth(tenantA, {
        ...modelRef,
        status: 'healthy',
        checkedAt: new Date(future).toISOString(),
        validUntil: new Date(future + 10_000).toISOString(),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
  });
  it('never exposes database error text or a vault reference in diagnostics', async () => {
    const failing = createModelRegistryStore({
      ...unused,
      transaction: async () => {
        throw new Error('password=secret vault://sensitive/reference');
      },
    });
    const error = await failing
      .registerConnection(tenantA, connection)
      .catch((value: unknown) => value);
    expect(error).toMatchObject({ reason: 'unavailable', message: 'Model registry unavailable' });
    expect(String(error)).not.toContain('secret');
    expect(JSON.stringify(error)).not.toContain('vault://');
  });

  it.each(['direct', 'queued'])(
    'drains only the tracked %s checkout while another tenant still has pending DNS',
    async (mode) => {
      const lookups: (() => void)[] = [];
      const lookup: LookupFunction = (_host, _options, callback) => {
        lookups.push(() => callback(new Error('lookup failed'), '', 0));
      };
      const mock = vi.spyOn(dns, 'lookup').mockImplementation(lookup as typeof dns.lookup);
      const database = openTenantDatabase({
        connectionString: 'postgresql://database.invalid/probe_fixture',
        transactionTimeoutMs: 200,
        maxConnections: 2,
      });
      const track = vi.fn<(completion: Promise<void>) => void>();
      const drained = vi.fn();
      const store = createModelRegistryStore(database);
      const blockers = mode === 'queued' ? [tenantA, tenantB] : [];
      try {
        const results = Promise.allSettled([
          ...blockers.map((tenant) => store.getSelection(tenant, modelRef)),
          store.getSelection(tenantA, modelRef, undefined, track),
          store.getSelection(tenantB, modelRef),
        ]);
        void track.mock.calls[0]![0].then(drained);
        expect(lookups).toHaveLength(2);
        for (let i = 0; i < blockers.length; i++) lookups.shift()!();
        expect((await results).every((result) => result.status === 'rejected')).toBe(true);
        await database.close();
        expect(lookups).toHaveLength(2);
        expect(drained).not.toHaveBeenCalled();
        lookups.shift()!();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(drained).toHaveBeenCalledOnce();
      } finally {
        for (const finish of lookups) finish();
        mock.mockRestore();
      }
    },
  );

  it('closes a tracked connection when the peer offers only unsupported SASL', async () => {
    let peer: Socket | undefined;
    const disconnected = vi.fn();
    const server = createServer((socket) => {
      peer = socket;
      socket.once('end', disconnected);
      socket.once('data', () => {
        // AuthenticationSASL with only PLAIN. Wait for the client to disconnect.
        socket.write(Buffer.from('520000000f0000000a504c41494e0000', 'hex'));
      });
    });
    server.listen(0, 'localhost');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const database = openTenantDatabase({
      connectionString: `postgresql://test:${randomUUID()}@localhost:${address.port}/probe_fixture?sslmode=disable`,
      transactionTimeoutMs: 2000,
    });
    const track = vi.fn<(completion: Promise<void>) => void>();
    const drained = vi.fn();
    try {
      const result = createModelRegistryStore(database).getSelection(
        tenantA,
        modelRef,
        undefined,
        track,
      );
      void track.mock.calls[0]![0].then(drained);
      await expect(result).rejects.toMatchObject({ reason: 'unavailable' });
      await database.close();
      await vi.waitFor(() => {
        expect(disconnected).toHaveBeenCalledOnce();
        expect(drained).toHaveBeenCalledOnce();
      });
    } finally {
      peer?.destroy();
      server.close();
    }
  });

  it('waits for pg to discard a late queued connection during shutdown', async () => {
    const peers: Socket[] = [];
    const first = gate();
    const second = gate();
    const server = createServer({ allowHalfOpen: true }, (peer) => {
      peers.push(peer);
      peer.once('data', peers.length === 1 ? first.open : second.open);
    });
    server.listen(0, 'localhost');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const database = openTenantDatabase({
      connectionString: `postgresql://localhost:${address.port}/probe_fixture?sslmode=disable`,
      transactionTimeoutMs: 300,
      maxConnections: 1,
    });
    const store = createModelRegistryStore(database);
    const track = vi.fn<(completion: Promise<void>) => void>();
    const drained = vi.fn();
    let closing: Promise<void> | undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const results = Promise.allSettled([
        store.getSelection(tenantA, modelRef),
        store.getSelection(tenantB, modelRef, undefined, track),
      ]);
      const completion = track.mock.calls[0]![0].then(drained);
      await first.wait;
      vi.advanceTimersByTime(150);
      peers[0]!.destroy();
      await second.wait;
      closing = database.close();
      // Expire the queue deadline while the replacement still has 150ms to connect.
      vi.advanceTimersByTime(150);
      expect((await results).map((result) => result.status)).toEqual(['rejected', 'rejected']);
      const late = peers[1]!;
      const terminated = once(late, 'end');
      // AuthenticationOk and ReadyForQuery. Keep the peer open after pg sends Terminate.
      late.write(Buffer.from('5200000008000000005a0000000549', 'hex'));
      await terminated;
      expect(drained).not.toHaveBeenCalled();
      late.end();
      await completion;
      expect(drained).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      for (const peer of peers) peer.destroy();
      server.close();
      await (closing ?? database.close());
    }
  });

  it.each(['missing', 'matching', 'connected'])(
    'drains pgpass past the result deadline (%s)',
    async (fixture) => {
      const started = gate();
      const closed = gate();
      let peer: Socket | undefined;
      const server = createServer((socket) => {
        peer = socket;
        socket.once('close', closed.open);
        // AuthenticationCleartextPassword
        socket.once('data', () => socket.write(Buffer.from('520000000800000003', 'hex')));
      });
      server.listen(0, 'localhost');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
      const database = openTenantDatabase({
        connectionString: `postgresql://localhost:${address.port}/probe_fixture?sslmode=disable`,
        transactionTimeoutMs: 150,
      });
      const directory = fs.mkdtempSync(join(tmpdir(), 'probe-'));
      const file = join(directory, 'pgpass');
      const password = randomUUID();
      if (fixture !== 'missing') {
        fs.writeFileSync(file, `localhost:${address.port}:probe_fixture:*:${password}\n`, {
          mode: 0o600,
        });
      }
      const closing = gate();
      const release = gate();
      const createStream = fs.createReadStream;
      const streams = vi.spyOn(fs, 'createReadStream').mockImplementation((path, options) => {
        if (path !== file) return createStream(path, options);
        return createStream(path, {
          fs: {
            open: fs.open,
            read: fs.read,
            close(fd: number, callback: (error: NodeJS.ErrnoException | null) => void) {
              closing.open();
              void release.wait.then(() => fs.close(fd, callback));
            },
          },
        });
      });
      vi.stubEnv('PGPASSFILE', file);
      vi.stubEnv('PGPASSWORD', undefined);
      let finish: (() => void) | undefined;
      const stat = fs.stat;
      const mock = vi.spyOn(fs, 'stat').mockImplementation((...args: unknown[]) => {
        const [path, callback] = args;
        if (path !== file || typeof callback !== 'function') return Reflect.apply(stat, fs, args);
        finish = () => Reflect.apply(stat, fs, args);
        started.open();
      });
      const track = vi.fn<(completion: Promise<void>) => void>();
      const drained = vi.fn();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const result = createModelRegistryStore(database).getSelection(
          tenantA,
          modelRef,
          undefined,
          track,
        );
        const completion = track.mock.calls[0]![0].then(drained);
        await started.wait;
        if (fixture === 'connected') {
          const response = once(peer!, 'data');
          finish!();
          finish = undefined;
          const [message] = (await response) as [Buffer];
          expect(message.subarray(5, -1).toString()).toBe(password);
          const query = once(peer!, 'data');
          // AuthenticationOk and ReadyForQuery, with file close still held.
          peer!.write(Buffer.from('5200000008000000005a0000000549', 'hex'));
          await query;
        }
        vi.advanceTimersByTime(150);
        await expect(result).rejects.toMatchObject({ reason: 'unavailable' });
        await closed.wait;
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(drained).not.toHaveBeenCalled();
        finish?.();
        finish = undefined;
        if (fixture !== 'missing') {
          await closing.wait;
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(drained).not.toHaveBeenCalled();
          release.open();
        }
        await completion;
        expect(drained).toHaveBeenCalledOnce();
      } finally {
        release.open();
        finish?.();
        streams.mockRestore();
        fs.rmSync(directory, { recursive: true, force: true });
        vi.useRealTimers();
        mock.mockRestore();
        vi.unstubAllEnvs();
        peer?.destroy();
        server.close();
        await database.close();
      }
    },
  );

  it('drains a failed cold checkout even when DNS outlives cancellation and pg timeout', async () => {
    const started = gate();
    let finish!: () => void;
    const lookup: LookupFunction = (_host, _options, callback) => {
      finish = () => callback(new Error('lookup failed'), '', 0);
      started.open();
    };
    const mock = vi.spyOn(dns, 'lookup').mockImplementation(lookup as typeof dns.lookup);
    const database = openTenantDatabase({
      connectionString: 'postgresql://database.invalid/probe_fixture',
      transactionTimeoutMs: 100,
    });
    const controller = new AbortController();
    const track = vi.fn<(completion: Promise<void>) => void>();
    const drained = vi.fn();
    try {
      const result = createModelRegistryStore(database).getSelection(
        tenantA,
        modelRef,
        controller.signal,
        track,
      );
      await started.wait;
      controller.abort();
      await expect(result).rejects.toMatchObject({ reason: 'unavailable' });
      const completion = track.mock.calls[0]![0].then(drained);
      await database.close();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(drained).not.toHaveBeenCalled();
      finish();
      await completion;
      expect(drained).toHaveBeenCalledOnce();
    } finally {
      mock.mockRestore();
    }
  });

  it('reports a discarded post-commit reset as pending until the client query settles', async () => {
    let notifyResetStarted!: () => void;
    const resetStarted = new Promise<void>((resolve) => {
      notifyResetStarted = resolve;
    });
    let finishReset!: () => void;
    const reset = new Promise<void>((resolve) => {
      finishReset = resolve;
    });
    let committed = false;
    simulateTenantPool(async (sql) => {
      if (sql === 'COMMIT') committed = true;
      if (committed && sql === 'DISCARD ALL') {
        notifyResetStarted();
        await reset;
      }
    });
    const database = openTenantDatabase({ connectionString: 'postgresql:///probe_fixture' });
    const store = createModelRegistryStore(database);
    const controller = new AbortController();
    const track = vi.fn<(completion: Promise<void>) => void>();
    try {
      const result = store.getSelection(tenantA, modelRef, controller.signal, track);
      await resetStarted;
      controller.abort();
      await expect(result).resolves.toBeUndefined();

      const [completion] = track.mock.calls[0]!;
      const drained = vi.fn();
      void completion.then(drained);
      await Promise.resolve();
      expect(drained).not.toHaveBeenCalled();
      finishReset();
      await completion;
      expect(drained).toHaveBeenCalledOnce();
    } finally {
      finishReset();
      await database.close();
      vi.restoreAllMocks();
    }
  });

  it.each(['statement', 'post-commit reset'] as const)(
    'waits for discarded client removal after a failed %s',
    async (failure) => {
      const closing = gate();
      const closed = gate();
      let committed = false;
      const statement = 'SELECT 1';
      simulateTenantPool(
        async (sql) => {
          if (sql === 'COMMIT') committed = true;
          if (
            (failure === 'statement' && sql === statement) ||
            (failure === 'post-commit reset' && committed && sql === 'DISCARD ALL')
          ) {
            throw new Error('simulated query failure');
          }
        },
        () => {
          closing.open();
          return closed.wait;
        },
      );
      const database = openTenantDatabase({ connectionString: 'postgresql:///probe_fixture' });
      const track = vi.fn<(completion: Promise<void>) => void>();
      try {
        const result = database.transaction(
          tenantA,
          async (queries) => {
            await queries.query(statement);
            return 'committed';
          },
          undefined,
          track,
        );
        if (failure === 'statement')
          await expect(result).rejects.toMatchObject({ reason: 'unavailable' });
        else await expect(result).resolves.toBe('committed');
        await closing.wait;

        const [completion] = track.mock.calls[0]!;
        const drained = vi.fn();
        void completion.then(drained);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(drained).not.toHaveBeenCalled();
        closed.open();
        await completion;
        expect(drained).toHaveBeenCalledOnce();
      } finally {
        closed.open();
        await database.close();
        vi.restoreAllMocks();
      }
    },
  );

  it('rejects a throwing receipt completion tracker before starting checkout', async () => {
    const pool = simulateTenantPool();
    const database = openTenantDatabase({ connectionString: 'postgresql:///probe_fixture' });
    const registry = createModelRegistryStore(database);
    const track = vi.fn((_completion: Promise<void>) => {
      throw new Error('simulated tracker failure');
    });
    try {
      await expect(
        registry.recordProbe(
          tenantA,
          {
            ...modelRef,
            id: randomUUID(),
            checkedAt: new Date().toISOString(),
            outcome: 'failed',
            usage: null,
          },
          undefined,
          track,
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(track).toHaveBeenCalledOnce();
      await expect(track.mock.calls[0]![0]).resolves.toBeUndefined();
      expect(pool.checkoutCount()).toBe(0);
      expect(pool.queryCount()).toBe(0);
    } finally {
      await database.close();
      vi.restoreAllMocks();
    }
  });

  it('redacts synchronous tracker throws on direct transactions before checkout', async () => {
    const pool = simulateTenantPool();
    const database = openTenantDatabase({ connectionString: 'postgresql:///probe_fixture' });
    const operation = vi.fn(async () => 'never');
    const privateDiagnostic = new Error('private registration diagnostic');
    const customTenantError = Object.assign(new TenantDatabaseError('unsafe_role'), {
      cause: privateDiagnostic,
    });
    try {
      for (const thrown of [privateDiagnostic, customTenantError]) {
        const track = vi.fn((_completion: Promise<void>) => {
          throw thrown;
        });
        let caught: unknown;
        try {
          await database.transaction(tenantA, operation, undefined, track);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(TenantDatabaseError);
        expect(caught).not.toBe(thrown);
        expect(caught).toMatchObject({
          reason: 'unavailable',
          message: 'Tenant database unavailable',
        });
        expect((caught as Error).cause).toBeUndefined();
        expect(track).toHaveBeenCalledOnce();
        await expect(track.mock.calls[0]![0]).resolves.toBeUndefined();
      }
      expect(operation).not.toHaveBeenCalled();
      expect(pool.checkoutCount()).toBe(0);
      expect(pool.queryCount()).toBe(0);
    } finally {
      await database.close();
      vi.restoreAllMocks();
    }
  });

  it('observes rejections from async transaction completion trackers without unhandled rejections', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const statement = 'SELECT 1';
    const started = gate();
    const release = gate();
    simulateTenantPool(async (sql) => {
      if (sql === statement) {
        started.open();
        await release.wait;
      }
    });
    const database = openTenantDatabase({ connectionString: 'postgresql:///probe_fixture' });
    const controller = new AbortController();
    let registered: Promise<void> | undefined;
    let asyncThrew = false;
    try {
      const result = database.transaction(
        tenantA,
        async (queries) => {
          await queries.query(statement);
        },
        controller.signal,
        async (completion) => {
          registered = completion;
          await completion;
          asyncThrew = true;
          throw new Error('private async transaction tracker failure');
        },
      );
      expect(registered).toBeDefined();
      await started.wait;
      controller.abort();
      await expect(result).rejects.toMatchObject({ reason: 'unavailable' });
      release.open();
      await registered;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(asyncThrew).toBe(true);
      expect(unhandled).toEqual([]);
    } finally {
      release.open();
      process.off('unhandledRejection', onUnhandled);
      await database.close();
      vi.restoreAllMocks();
    }
  });

  it('waits for an outstanding statement when the transaction callback returns early', async () => {
    const statement = 'SELECT 1';
    const query = gate();
    simulateTenantPool(async (sql) => {
      if (sql === statement) await query.wait;
    });
    const database = openTenantDatabase({ connectionString: 'postgresql:///probe_fixture' });
    const track = vi.fn<(completion: Promise<void>) => void>();
    try {
      const result = database.transaction(
        tenantA,
        async (queries) => {
          void queries.query(statement);
        },
        undefined,
        track,
      );
      await expect(result).rejects.toMatchObject({ reason: 'unavailable' });
      const drained = vi.fn();
      const completion = track.mock.calls[0]![0].then(drained);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(drained).not.toHaveBeenCalled();
      query.open();
      await completion;
      expect(drained).toHaveBeenCalledOnce();
    } finally {
      query.open();
      await database.close();
      vi.restoreAllMocks();
    }
  });
});

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('persisted registry using a real restricted tenant role', () => {
  let fixture: DisposablePostgres;
  let database: TenantDatabase;
  let directPool: Pool;
  let columnPool: Pool;
  let store: ModelRegistryStore;
  let schema: string;
  const role = `registry_${randomUUID().replaceAll('-', '')}`;
  const password = randomUUID();
  const columnRole = `registry_columns_${randomUUID().replaceAll('-', '')}`;
  const migrations = fileURLToPath(new URL('../migrations/', import.meta.url));

  async function direct(
    pool: Pool,
    tenantId: string,
    sql: string,
    values?: unknown[],
    commit = false,
  ) {
    const client = await pool.connect();
    let completed = false;
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('search_path',$1,true),set_config('app.tenant_id',$2,true)",
        [`pg_catalog, "${schema}", pg_temp`, tenantId],
      );
      const result = await client.query(sql, values);
      if (commit) {
        await client.query('COMMIT');
        completed = true;
      }
      return result;
    } finally {
      try {
        if (!completed) await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  }
  const reviewInsert = `INSERT INTO provider_activation_reviews
    (tenant_id,id,connection_id,connection_version,provider_fingerprint,contract_version,contract_sha256,document_url,reviewed_by,reviewed_at,expires_at,decision)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`;
  function syntheticReviewValues(
    tenantId: string,
    connectionId: string,
    id: string,
    reviewedAt: string,
    decision: 'approved' | 'rejected' = 'approved',
  ) {
    return [
      tenantId,
      id,
      connectionId,
      1,
      registryProviderFingerprint('openai'),
      'managed-api/v1',
      `sha256:${'a'.repeat(64)}`,
      'https://example.com/synthetic-test-terms',
      'synthetic-test-owner',
      reviewedAt,
      new Date(Date.parse(reviewedAt) + 60_000).toISOString(),
      decision,
    ];
  }
  async function syntheticConnection() {
    const value = {
      ...connection,
      id: randomUUID(),
      providerId: 'openai' as const,
      endpointOrigin: 'https://api.openai.com',
      vaultReference: 'vault://synthetic/terms-test',
    };
    const entry = { ...model, id: randomUUID(), connectionId: value.id };
    await store.registerConnection(tenantA, value);
    await store.registerModel(tenantA, entry);
    return {
      connection: value,
      model: entry,
      ref: { modelId: entry.id, modelVersion: entry.version },
    };
  }
  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    schema = fixture.schema;
    await runMigrations(fixture.worker, { directory: migrations, schema });
    await fixture.admin.query(
      `INSERT INTO "${schema}".tenants(id,slug,name) VALUES ($1,'registry-a','A'),($2,'registry-b','B')`,
      [tenantA, tenantB],
    );
    await fixture.admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    for (const table of [
      'provider_connection_versions',
      'provider_connection_states',
      'model_registry_versions',
      'model_registry_states',
      'provider_activation_reviews',
      'model_probe_receipts',
    ]) {
      await fixture.admin.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON "${schema}"."${table}" TO "${role}"`,
      );
    }
    const url = new URL('postgresql://localhost/postgres');
    url.username = role;
    url.password = password;
    url.searchParams.set('host', String(fixture.worker.options.host));
    url.searchParams.set('port', String(fixture.worker.options.port));
    directPool = new Pool({ connectionString: url.toString(), max: 2 });
    await fixture.admin.query(`CREATE ROLE "${columnRole}" LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${columnRole}"`);
    await fixture.admin.query(
      `GRANT SELECT,DELETE ON "${schema}".provider_activation_reviews TO "${columnRole}"`,
    );
    await fixture.admin.query(
      `GRANT INSERT (tenant_id,id,connection_id,connection_version,provider_fingerprint,contract_version,contract_sha256,document_url,reviewed_by,reviewed_at,expires_at,decision,revoked_at), UPDATE(revoked_at) ON "${schema}".provider_activation_reviews TO "${columnRole}"`,
    );
    const columnUrl = new URL(url);
    columnUrl.username = columnRole;
    columnPool = new Pool({ connectionString: columnUrl.toString(), max: 1 });
    database = openTenantDatabase({ connectionString: url.toString(), schema, maxConnections: 2 });
    store = createModelRegistryStore(database);
  }, 30_000);
  afterAll(async () => {
    await Promise.all([database?.close(), directPool?.end(), columnPool?.end()]);
    await fixture?.close();
  });

  it('refuses an owner inverse when another tenant retains registry records', async () => {
    const retainedConnection = { ...connection, id: randomUUID() };
    const retainedModel = { ...model, id: randomUUID(), connectionId: retainedConnection.id };
    await store.registerConnection(tenantB, retainedConnection);
    await store.registerModel(tenantB, retainedModel);
    const reviewId = randomUUID();
    const values = syntheticReviewValues(
      tenantB,
      retainedConnection.id,
      reviewId,
      '2025-01-01T00:00:00.000Z',
      'rejected',
    );
    values[4] = registryProviderFingerprint('mock');
    await direct(fixture.worker, tenantB, reviewInsert, values, true);
    const tables = [
      'provider_connection_versions',
      'provider_connection_states',
      'model_registry_versions',
      'model_registry_states',
      'provider_activation_reviews',
    ];
    const snapshot = async () =>
      Promise.all(
        tables.map(async (table) => {
          const rows = await fixture.admin.query(
            `SELECT to_jsonb(t) AS row FROM "${schema}"."${table}" t ORDER BY t.id`,
          );
          const flags = await fixture.admin.query(
            'SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass',
            [`"${schema}"."${table}"`],
          );
          return { rows: rows.rows, flags: flags.rows };
        }),
      );
    const before = await snapshot();
    const schemaObjects = () =>
      fixture.admin.query(
        `SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid) AS definition
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND NOT t.tgisinternal AND c.relname = ANY($2::text[])
       ORDER BY c.relname, t.tgname`,
        [schema, tables],
      );
    const triggersBefore = (await schemaObjects()).rows;
    expect(
      before.every(
        ({ rows, flags }) =>
          rows.length > 0 && flags[0]?.relrowsecurity && flags[0]?.relforcerowsecurity,
      ),
    ).toBe(true);
    for (const table of tables) {
      const hidden = await direct(
        fixture.worker,
        tenantA,
        `SELECT count(*)::int AS count FROM "${table}"`,
      );
      expect(hidden.rows[0]?.count).toBe(0);
    }
    const down = await readFile(
      new URL('../migrations/0040_model_registry.down.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('search_path',$1,true),set_config('app.tenant_id',$2,true)",
        [`pg_catalog, "${schema}", pg_temp`, tenantA],
      );
      const owner = await client.query(
        `SELECT bool_and(NOT r.rolsuper AND NOT r.rolbypassrls
        AND c.relowner = r.oid) AS owns FROM pg_roles r
        JOIN pg_class c ON c.oid = ANY($1::regclass[]) WHERE r.rolname = current_user`,
        [tables.map((table) => `"${schema}"."${table}"`)],
      );
      expect(owner.rows[0]?.owns).toBe(true);
      await expect(client.query(down)).rejects.toMatchObject({
        code: '23514',
        message: 'registry rollback requires no retained registry records',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(await snapshot()).toEqual(before);
    expect((await schemaObjects()).rows).toEqual(triggersBefore);
  });

  it('commits exact immutable definitions and reads persisted defaults back', async () => {
    const saved = await store.registerConnection(tenantA, connection);
    expect(saved).toEqual({
      ...connection,
      providerFingerprint: registryProviderFingerprint('mock'),
      enabled: false,
      revoked: false,
    });
    expect(await store.registerConnection(tenantA, connection)).toEqual(saved);
    const vendorOne = await store.registerConnection(tenantA, {
      ...connection,
      id: randomUUID(),
      providerId: 'openai',
      endpointOrigin: 'https://api.openai.com',
      vaultReference: 'vault://account/one',
    });
    const vendorTwo = await store.registerConnection(tenantA, {
      ...connection,
      id: randomUUID(),
      providerId: 'openai',
      endpointOrigin: 'https://api.openai.com',
      vaultReference: 'vault://account/two',
    });
    const otherVendor = await store.registerConnection(tenantA, {
      ...connection,
      id: randomUUID(),
      providerId: 'anthropic',
      endpointOrigin: 'https://api.anthropic.com',
      vaultReference: 'vault://account/three',
    });
    expect(vendorOne.providerFingerprint).toBe(registryProviderFingerprint('openai'));
    expect(vendorTwo.providerFingerprint).toBe(vendorOne.providerFingerprint);
    expect(otherVendor.providerFingerprint).toBe(registryProviderFingerprint('anthropic'));
    expect(otherVendor.providerFingerprint).not.toBe(vendorOne.providerFingerprint);
    expect(vendorOne.enabled).toBe(false);

    expect(await store.registerModel(tenantA, model)).toEqual({
      ...model,
      enabled: false,
      health: { status: 'unknown', checkedAt: null, validUntil: null },
    });
    expect(await store.getSelection(tenantA, modelRef)).toEqual({
      connection: saved,
      activationReview: null,
      model: {
        ...model,
        enabled: false,
        health: { status: 'unknown', checkedAt: null, validUntil: null },
      },
    });
    const committed = await fixture.admin.query(
      `SELECT count(*)::int AS count FROM "${schema}".model_registry_versions WHERE tenant_id=$1 AND id=$2`,
      [tenantA, model.id],
    );
    expect(committed.rows[0]?.count).toBe(1);
  });

  it('selects coexisting model and connection versions independently', async () => {
    const connectionId = randomUUID();
    const modelId = randomUUID();
    const connectionOne = { ...connection, id: connectionId, version: 1 };
    const connectionTwo = {
      ...connectionOne,
      version: 2,
      vaultReference: 'vault://local/mock-v2',
    };
    const modelOne: RegistryModelInput = {
      ...model,
      id: modelId,
      version: 1,
      connectionId,
      connectionVersion: 2,
    };
    const modelTwo: RegistryModelInput = {
      ...modelOne,
      version: 2,
      connectionVersion: 1,
      modelAlias: 'review-large',
      capabilities: { streaming: false, structuredOutput: false },
      contextWindow: 16384,
      maxOutputTokens: 2048,
      promptCompatibility: 'plain-text/v1',
    };
    const savedOne = await store.registerConnection(tenantA, connectionOne);
    const savedTwo = await store.registerConnection(tenantA, connectionTwo);
    await store.registerModel(tenantA, modelOne);
    await store.registerModel(tenantA, modelTwo);
    await store.setConnectionEnabled(tenantA, { id: connectionId, version: 2, enabled: true });
    await store.setModelEnabled(tenantA, { id: modelId, version: 1, enabled: true });
    const health = {
      status: 'healthy' as const,
      checkedAt: '2024-01-01T00:00:00.000Z',
      validUntil: '2024-01-01T00:01:00.000Z',
    };
    await store.recordHealth(tenantA, { modelId, modelVersion: 1, ...health });

    expect(await store.getSelection(tenantA, { modelId, modelVersion: 1 })).toEqual({
      connection: { ...savedTwo, enabled: true },
      activationReview: null,
      model: { ...modelOne, enabled: true, health },
    });
    expect(await store.getSelection(tenantA, { modelId, modelVersion: 2 })).toEqual({
      connection: savedOne,
      activationReview: null,
      model: {
        ...modelTwo,
        enabled: false,
        health: { status: 'unknown', checkedAt: null, validUntil: null },
      },
    });
  });

  it('converges concurrent first registrations across every actual unique arbiter', async () => {
    const indexes = await fixture.admin.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename='provider_connection_versions'`,
      [schema],
    );
    expect(indexes.rows.map((row) => row.indexdef).join('\n')).toContain(
      '(tenant_id, id, version, provider_fingerprint)',
    );
    expect(indexes.rows.map((row) => row.indexdef).join('\n')).toContain(
      '(tenant_id, id, version)',
    );
    const connectionString = directPool.options.connectionString;
    if (!connectionString) throw new Error('restricted connection string missing');
    const concurrentDatabase = openTenantDatabase({
      connectionString,
      schema,
      maxConnections: 4,
    });
    let arrived = 0;
    let release: () => void = () => {};
    let gate: Promise<void>;
    const databaseFailures: { code: unknown; constraint: unknown }[] = [];
    const concurrentStore = createModelRegistryStore({
      close: () => concurrentDatabase.close(),
      transaction: (tenant, use, signal) =>
        concurrentDatabase.transaction(
          tenant,
          async (q) => {
            if (++arrived === 4) release();
            await gate;
            try {
              return await use(q);
            } catch (error) {
              if (error && typeof error === 'object' && 'code' in error) {
                databaseFailures.push({
                  code: error.code,
                  constraint: 'constraint' in error ? error.constraint : undefined,
                });
              }
              throw error;
            }
          },
          signal,
        ),
    });
    const failures: string[] = [];
    try {
      for (const providerId of ['mock', 'openai', 'anthropic'] as const) {
        for (let iteration = 0; iteration < 40; iteration++) {
          const value: RegistryConnectionInput = {
            ...connection,
            id: randomUUID(),
            providerId,
            endpointOrigin:
              providerId === 'mock'
                ? 'mock://local'
                : providerId === 'openai'
                  ? 'https://api.openai.com'
                  : 'https://api.anthropic.com',
          };
          arrived = 0;
          gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          const results = await Promise.allSettled(
            Array.from({ length: 4 }, () => concurrentStore.registerConnection(tenantA, value)),
          );
          const expected = {
            ...value,
            providerFingerprint: registryProviderFingerprint(providerId),
            enabled: false,
            revoked: false,
          };
          for (const result of results) {
            if (result.status === 'rejected') failures.push(String(result.reason));
            else expect(result.value).toEqual(expected);
          }
          for (const table of ['provider_connection_versions', 'provider_connection_states']) {
            const rows = await direct(
              directPool,
              tenantA,
              `SELECT count(*)::int AS count FROM ${table} WHERE tenant_id=$1 AND id=$2 AND version=$3`,
              [tenantA, value.id, value.version],
            );
            expect(rows.rows[0]?.count).toBe(1);
          }
          await expect(
            store.registerConnection(tenantA, {
              ...value,
              vaultReference: 'vault://changed/reference',
            }),
          ).rejects.toMatchObject({ reason: 'conflict' });
          await expect(
            store.registerConnection(tenantA, {
              ...value,
              providerId: providerId === 'mock' ? 'openai' : 'mock',
              endpointOrigin: providerId === 'mock' ? 'https://api.openai.com' : 'mock://local',
            }),
          ).rejects.toMatchObject({ reason: 'conflict' });
          expect(await store.registerConnection(tenantA, value)).toEqual(expected);
        }
      }
      expect(databaseFailures).toEqual([]);
      expect(failures, '480 equal registrations across 120 fresh identities').toEqual([]);
    } finally {
      await concurrentDatabase.close();
    }
  }, 30_000);

  it('rejects conflicting immutable versions without overwriting prior values', async () => {
    await expect(
      store.registerConnection(tenantA, {
        ...connection,
        vaultReference: 'vault://another/reference',
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      store.registerModel(tenantA, { ...model, maxOutputTokens: 512 }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect((await store.getSelection(tenantA, modelRef))?.connection.vaultReference).toBe(
      connection.vaultReference,
    );
    expect((await store.getSelection(tenantA, modelRef))?.model.maxOutputTokens).toBe(1024);
    await expect(
      direct(directPool, tenantA, 'UPDATE model_registry_versions SET model_alias=$1 WHERE id=$2', [
        'rewritten',
        model.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      direct(directPool, tenantA, 'DELETE FROM provider_connection_versions WHERE id=$1', [
        connection.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps same IDs separate by tenant and prevents cross-tenant references', async () => {
    expect(await store.getSelection(tenantB, modelRef)).toBeUndefined();
    await expect(store.registerModel(tenantB, model)).rejects.toMatchObject({
      reason: 'not_found',
    });
    const otherConnection = { ...connection, id: randomUUID() };
    await store.registerConnection(tenantB, otherConnection);
    await expect(
      store.registerModel(tenantA, {
        ...model,
        id: randomUUID(),
        connectionId: otherConnection.id,
      }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await store.registerConnection(tenantB, connection);
    await store.registerModel(tenantB, { ...model, modelAlias: 'tenant-b-model' });
    expect((await store.getSelection(tenantB, modelRef))?.model.modelAlias).toBe('tenant-b-model');
    expect((await store.getSelection(tenantA, modelRef))?.model.modelAlias).toBe(model.modelAlias);
    const scoped = await direct(
      directPool,
      tenantA,
      'SELECT DISTINCT tenant_id FROM model_registry_versions',
    );
    expect(scoped.rows).toEqual([{ tenant_id: tenantA }]);
    await expect(
      direct(
        directPool,
        tenantA,
        'INSERT INTO provider_connection_states(tenant_id,id,version) VALUES ($1,$2,2)',
        [tenantB, connection.id],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('blocks TRUNCATE by a granted nonowner and actual owner on each protected table', async () => {
    const tables = [
      'provider_connection_versions',
      'provider_connection_states',
      'model_registry_versions',
      'model_registry_states',
      'provider_activation_reviews',
      'model_fallback_list_versions',
      'model_fallback_list_members',
    ];
    // CASCADE must reach all dependents so a row guard, not missing privileges, rejects it.
    const truncateGrantTables = [
      ...tables,
      'allowed_model_pool_members',
      'model_use_grants',
      'model_probe_receipts',
      'review_run_routing',
    ];
    for (const table of truncateGrantTables) {
      await fixture.admin.query(`GRANT TRUNCATE ON "${schema}"."${table}" TO "${role}"`);
    }
    try {
      for (const table of tables) {
        for (const pool of [directPool, fixture.worker]) {
          await expect(pool.query(`TRUNCATE "${schema}"."${table}" CASCADE`)).rejects.toMatchObject(
            { code: '23514' },
          );
        }
      }
      await expect(
        directPool.query(
          `TRUNCATE ${truncateGrantTables.map((table) => `"${schema}"."${table}"`).join(', ')}`,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    } finally {
      for (const table of truncateGrantTables) {
        await fixture.admin.query(`REVOKE TRUNCATE ON "${schema}"."${table}" FROM "${role}"`);
      }
    }
    // A regular temporary table remains truncatable, proving this is not a blanket SQL failure.
    const client = await fixture.worker.connect();
    try {
      await client.query('CREATE TEMP TABLE registry_truncate_control (value integer)');
      await client.query('INSERT INTO registry_truncate_control VALUES (1)');
      await client.query('TRUNCATE registry_truncate_control');
      expect(
        (await client.query('SELECT count(*)::int AS n FROM registry_truncate_control')).rows[0].n,
      ).toBe(0);
      await client.query('DROP TABLE registry_truncate_control');
    } finally {
      client.release();
    }
  });

  it('keeps unhealthy health on equal timestamps in both commit orders and direct writes', async () => {
    for (const order of [
      ['healthy', 'unhealthy'],
      ['unhealthy', 'healthy'],
    ] as const) {
      const target = await syntheticConnection();
      const now = Date.now();
      const observation = {
        ...target.ref,
        checkedAt: new Date(now).toISOString(),
        validUntil: new Date(now + 60_000).toISOString(),
      };
      await store.recordHealth(tenantA, { ...observation, status: order[0] });
      if (order[1] === 'healthy') {
        await expect(
          store.recordHealth(tenantA, { ...observation, status: order[1] }),
        ).rejects.toMatchObject({ reason: 'conflict' });
      } else {
        await store.recordHealth(tenantA, { ...observation, status: order[1] });
      }
      expect((await store.getSelection(tenantA, target.ref))?.model.health.status).toBe(
        'unhealthy',
      );
      await expect(
        direct(
          directPool,
          tenantA,
          'UPDATE model_registry_states SET health_status=$1 WHERE id=$2 AND version=$3',
          ['healthy', target.model.id, target.model.version],
        ),
      ).rejects.toMatchObject({ code: '23514' });
      // Newer healthy observations are allowed as a negative control.
      await store.recordHealth(tenantA, {
        ...observation,
        status: 'healthy',
        checkedAt: new Date(now + 1).toISOString(),
      });
      expect((await store.getSelection(tenantA, target.ref))?.model.health.status).toBe('healthy');
    }
  });

  it('records exact-version health and rejects stale observation overwrites', async () => {
    await store.setConnectionEnabled(tenantA, { id: connection.id, version: 1, enabled: true });
    await store.setModelEnabled(tenantA, { id: model.id, version: 1, enabled: true });
    const now = Date.now();
    const health = {
      ...modelRef,
      status: 'healthy' as const,
      checkedAt: new Date(now).toISOString(),
      validUntil: new Date(now + 60_000).toISOString(),
    };
    await store.recordHealth(tenantA, health);
    const readback = await store.getSelection(tenantA, modelRef);
    expect(readback?.connection.enabled).toBe(true);
    expect(readback?.model).toMatchObject({
      enabled: true,
      health: { status: 'healthy', checkedAt: health.checkedAt, validUntil: health.validUntil },
    });
    await expect(
      store.recordHealth(tenantA, {
        ...health,
        status: 'unhealthy',
        checkedAt: new Date(now - 1).toISOString(),
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect((await store.getSelection(tenantA, modelRef))?.model.health.status).toBe('healthy');
    await expect(
      direct(directPool, tenantA, 'DELETE FROM model_registry_states WHERE id=$1', [model.id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      direct(directPool, tenantA, 'UPDATE model_registry_states SET version=2 WHERE id=$1', [
        model.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      direct(
        directPool,
        tenantA,
        "UPDATE model_registry_states SET health_status='unknown',checked_at=NULL,valid_until=NULL WHERE id=$1",
        [model.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      store.setModelEnabled(tenantA, { id: model.id, version: 2, enabled: true }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    expect(
      await store.getSelection(tenantA, { modelId: model.id, modelVersion: 2 }),
    ).toBeUndefined();
  });

  it('cannot report committed registration when the transaction rolls back at COMMIT', async () => {
    const failedModel = { ...model, id: randomUUID() };
    const failingDatabase: TenantDatabase = {
      close: async () => {},
      transaction: (tenant, use, signal) =>
        database.transaction(
          tenant,
          async (q) => {
            const result = await use(q);
            await q.query('SELECT 1/0').catch(() => {});
            return result;
          },
          signal,
        ),
    };
    await expect(
      createModelRegistryStore(failingDatabase).registerModel(tenantA, failedModel),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      await store.getSelection(tenantA, { modelId: failedModel.id, modelVersion: 1 }),
    ).toBeUndefined();
  });

  it('permanently revokes a version even for a role with ordinary DELETE and UPDATE grants', async () => {
    await store.revokeConnection(tenantA, { id: connection.id, version: 1 });
    expect((await store.getSelection(tenantA, modelRef))?.connection).toMatchObject({
      enabled: false,
      revoked: true,
    });
    await expect(
      store.setConnectionEnabled(tenantA, { id: connection.id, version: 1, enabled: true }),
    ).rejects.toMatchObject({ reason: 'revoked' });
    await expect(
      direct(directPool, tenantA, 'DELETE FROM provider_connection_states WHERE id=$1', [
        connection.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      direct(directPool, tenantA, 'UPDATE provider_connection_states SET version=2 WHERE id=$1', [
        connection.id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      direct(
        directPool,
        tenantA,
        'UPDATE provider_connection_states SET revoked=false WHERE id=$1',
        [connection.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      store.registerModel(tenantA, { ...model, id: randomUUID() }),
    ).rejects.toMatchObject({ reason: 'revoked' });
    expect((await store.getSelection(tenantB, modelRef))?.connection.revoked).toBe(false);
  });

  it('reserves activation evidence writes for the actual owner despite table or column DML grants', async () => {
    const target = await syntheticConnection();
    const reviewId = randomUUID();
    const reviewedAt = new Date(Date.now() - 10_000).toISOString();
    const values = syntheticReviewValues(tenantA, target.connection.id, reviewId, reviewedAt);
    const owner = await fixture.worker.query(
      'SELECT r.rolsuper FROM pg_roles r WHERE r.rolname=current_user',
    );
    expect(owner.rows[0]?.rolsuper).toBe(false);
    await direct(fixture.worker, tenantA, reviewInsert, values, true);
    expect((await store.getSelection(tenantA, target.ref))?.activationReview).toMatchObject({
      id: reviewId,
      decision: 'approved',
      reviewedBy: 'synthetic-test-owner',
    });
    const columnGrants = await direct(
      columnPool,
      tenantA,
      `SELECT has_table_privilege(current_user,$1,'INSERT,UPDATE') AS table_write,
      has_any_column_privilege(current_user,$1,'INSERT,UPDATE') AS column_write`,
      [`${schema}.provider_activation_reviews`],
    );
    expect(columnGrants.rows[0]).toEqual({ table_write: false, column_write: true });
    for (const pool of [directPool, columnPool]) {
      await expect(
        direct(
          pool,
          tenantA,
          reviewInsert,
          syntheticReviewValues(tenantA, target.connection.id, randomUUID(), reviewedAt),
        ),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        direct(pool, tenantA, 'UPDATE provider_activation_reviews SET revoked_at=$1 WHERE id=$2', [
          new Date().toISOString(),
          reviewId,
        ]),
      ).rejects.toMatchObject({ code: '42501' });
      // PostgreSQL DELETE privileges are table-level; INSERT/UPDATE above are also tested with column-only write grants.
      await expect(
        direct(pool, tenantA, 'DELETE FROM provider_activation_reviews WHERE id=$1', [reviewId]),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      direct(
        fixture.worker,
        tenantA,
        "UPDATE provider_activation_reviews SET decision='rejected' WHERE id=$1",
        [reviewId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      direct(fixture.worker, tenantA, 'DELETE FROM provider_activation_reviews WHERE id=$1', [
        reviewId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps activation evidence tenant-bound and never falls back past the latest rejected or revoked review', async () => {
    const target = await syntheticConnection();
    const now = Date.now();
    const old = randomUUID();
    const rejected = randomUUID();
    const latest = randomUUID();
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(
        tenantA,
        target.connection.id,
        old,
        new Date(now - 30_000).toISOString(),
      ),
      true,
    );
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(
        tenantA,
        target.connection.id,
        rejected,
        new Date(now - 20_000).toISOString(),
        'rejected',
      ),
      true,
    );
    expect((await store.getSelection(tenantA, target.ref))?.activationReview).toMatchObject({
      id: rejected,
      decision: 'rejected',
    });
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(
        tenantA,
        target.connection.id,
        latest,
        new Date(now - 10_000).toISOString(),
      ),
      true,
    );
    const revokedAt = new Date(now).toISOString();
    await direct(
      fixture.worker,
      tenantA,
      'UPDATE provider_activation_reviews SET revoked_at=$1 WHERE id=$2',
      [revokedAt, latest],
      true,
    );
    expect((await store.getSelection(tenantA, target.ref))?.activationReview).toMatchObject({
      id: latest,
      decision: 'approved',
      revokedAt,
    });
    await expect(
      direct(
        fixture.worker,
        tenantA,
        'UPDATE provider_activation_reviews SET revoked_at=NULL WHERE id=$1',
        [latest],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      direct(
        fixture.worker,
        tenantA,
        'UPDATE provider_activation_reviews SET revoked_at=$1 WHERE id=$2',
        [new Date(now + 1).toISOString(), latest],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await store.registerConnection(tenantB, target.connection);
    await store.registerModel(tenantB, target.model);
    const otherReview = randomUUID();
    await direct(
      fixture.worker,
      tenantB,
      reviewInsert,
      syntheticReviewValues(
        tenantB,
        target.connection.id,
        otherReview,
        new Date(now - 1).toISOString(),
      ),
      true,
    );
    expect((await store.getSelection(tenantB, target.ref))?.activationReview).toMatchObject({
      id: otherReview,
      tenantId: tenantB,
      revokedAt: null,
    });
    expect((await store.getSelection(tenantA, target.ref))?.activationReview?.id).toBe(latest);
    const visible = await direct(
      directPool,
      tenantA,
      'SELECT DISTINCT tenant_id FROM provider_activation_reviews',
    );
    expect(visible.rows).toEqual([{ tenant_id: tenantA }]);
    const tiedAt = new Date(now - 5_000).toISOString();
    const lowId = '00000000-0000-0000-0000-000000000001';
    const highId = '00000000-0000-0000-0000-000000000002';
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, lowId, tiedAt),
      true,
    );
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, highId, tiedAt, 'rejected'),
      true,
    );
    expect((await store.getSelection(tenantA, target.ref))?.activationReview).toMatchObject({
      id: highId,
      decision: 'rejected',
    });
    // A lower UUID denial must dominate an approval at the same timestamp too.
    const lowRejection = '00000000-0000-0000-0000-000000000003';
    const highApproval = '00000000-0000-0000-0000-000000000004';
    const oppositeTieAt = new Date(now - 4_000).toISOString();
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, lowRejection, oppositeTieAt, 'rejected'),
      true,
    );
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, highApproval, oppositeTieAt),
      true,
    );
    expect((await store.getSelection(tenantA, target.ref))?.activationReview).toMatchObject({
      id: lowRejection,
      decision: 'rejected',
    });
    const lowRevoked = '00000000-0000-0000-0000-000000000005';
    const highUnrevoked = '00000000-0000-0000-0000-000000000006';
    const lowRevokedTieAt = new Date(now - 3_000).toISOString();
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, lowRevoked, lowRevokedTieAt),
      true,
    );
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, highUnrevoked, lowRevokedTieAt),
      true,
    );
    await direct(
      fixture.worker,
      tenantA,
      'UPDATE provider_activation_reviews SET revoked_at=$1 WHERE id=$2',
      [revokedAt, lowRevoked],
      true,
    );
    expect((await store.getSelection(tenantA, target.ref))?.activationReview).toMatchObject({
      id: lowRevoked,
      revokedAt,
    });
    const lowUnrevoked = '00000000-0000-0000-0000-000000000007';
    const highRevoked = '00000000-0000-0000-0000-000000000008';
    const highRevokedTieAt = new Date(now - 2_000).toISOString();
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, lowUnrevoked, highRevokedTieAt),
      true,
    );
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, highRevoked, highRevokedTieAt),
      true,
    );
    await direct(
      fixture.worker,
      tenantA,
      'UPDATE provider_activation_reviews SET revoked_at=$1 WHERE id=$2',
      [revokedAt, highRevoked],
      true,
    );
    expect((await store.getSelection(tenantA, target.ref))?.activationReview).toMatchObject({
      id: highRevoked,
      revokedAt,
    });
  });

  it('rejects mismatched provider identity, submillisecond evidence and excessive activation lifetime', async () => {
    const target = await syntheticConnection();
    const reviewedAt = new Date(Date.now() - 10_000).toISOString();
    const wrongIdentity = syntheticReviewValues(
      tenantA,
      target.connection.id,
      randomUUID(),
      reviewedAt,
    );
    wrongIdentity[4] = registryProviderFingerprint('anthropic');
    await expect(
      direct(fixture.worker, tenantA, reviewInsert, wrongIdentity),
    ).rejects.toMatchObject({ code: '23503' });
    const precise = syntheticReviewValues(tenantA, target.connection.id, randomUUID(), reviewedAt);
    precise[9] = reviewedAt.replace('Z', '001Z');
    await expect(direct(fixture.worker, tenantA, reviewInsert, precise)).rejects.toMatchObject({
      code: '23514',
    });
    const preciseExpiry = syntheticReviewValues(
      tenantA,
      target.connection.id,
      randomUUID(),
      reviewedAt,
    );
    preciseExpiry[10] = String(preciseExpiry[10]).replace('Z', '001Z');
    await expect(
      direct(fixture.worker, tenantA, reviewInsert, preciseExpiry),
    ).rejects.toMatchObject({ code: '23514' });
    const revocationId = randomUUID();
    await direct(
      fixture.worker,
      tenantA,
      reviewInsert,
      syntheticReviewValues(tenantA, target.connection.id, revocationId, reviewedAt),
      true,
    );
    await expect(
      direct(
        fixture.worker,
        tenantA,
        'UPDATE provider_activation_reviews SET revoked_at=$1 WHERE id=$2',
        [new Date().toISOString().replace('Z', '001Z'), revocationId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const tooLong = syntheticReviewValues(tenantA, target.connection.id, randomUUID(), reviewedAt);
    tooLong[10] = new Date(Date.parse(reviewedAt) + 90 * 24 * 60 * 60 * 1000 + 1).toISOString();
    await expect(direct(fixture.worker, tenantA, reviewInsert, tooLong)).rejects.toMatchObject({
      code: '23514',
    });
    const unsafeUrl = syntheticReviewValues(
      tenantA,
      target.connection.id,
      randomUUID(),
      reviewedAt,
    );
    unsafeUrl[7] = 'https://secret@example.com/terms?token=secret';
    await expect(direct(fixture.worker, tenantA, reviewInsert, unsafeUrl)).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('does not persist work for an already-cancelled operation', async () => {
    const controller = new AbortController();
    controller.abort();
    const cancelled = { ...connection, id: randomUUID() };
    await expect(
      store.registerConnection(tenantA, cancelled, controller.signal),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const found = await fixture.admin.query(
      `SELECT 1 FROM "${schema}".provider_connection_versions WHERE id=$1`,
      [cancelled.id],
    );
    expect(found.rows).toHaveLength(0);
  });
  it('retains out-of-order evidence while health stays monotonic and fail-closed', async () => {
    const registered = await syntheticConnection();
    const checkedAt = '2024-01-02T00:00:00.000Z';
    const failed = {
      ...registered.ref,
      id: randomUUID(),
      checkedAt,
      outcome: 'failed' as const,
      usage: null,
    };
    const passed = {
      ...registered.ref,
      id: randomUUID(),
      checkedAt,
      outcome: 'passed' as const,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
    await store.recordProbe(tenantA, failed);
    await store.recordProbe(tenantA, passed);
    const stale = { ...passed, id: randomUUID(), checkedAt: '2024-01-01T00:00:00.000Z' };
    await store.recordProbe(tenantA, stale);
    expect(
      (await store.listProbes(tenantA, registered.ref)).map((receipt) => receipt.id).sort(),
    ).toEqual([failed.id, passed.id, stale.id].sort());
    const health = (await store.getSelection(tenantA, registered.ref))?.model.health;
    expect(health).toEqual({
      status: 'unhealthy',
      checkedAt,
      validUntil: '2024-01-02T00:05:00.000Z',
    });

    const newerDuplicate = { ...passed, id: failed.id, checkedAt: '2024-01-03T00:00:00.000Z' };
    await expect(store.recordProbe(tenantA, newerDuplicate)).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect((await store.getSelection(tenantA, registered.ref))?.model.health).toEqual(health);

    for (const [tenant, reference] of [
      [tenantA, { ...registered.ref, modelId: randomUUID() }],
      [tenantA, { ...registered.ref, modelVersion: 2 }],
      [tenantB, registered.ref],
    ] as const) {
      await expect(
        store.recordProbe(tenant, { ...passed, ...reference, id: randomUUID() }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(await store.listProbes(tenant, reference)).toEqual([]);
    }
    expect((await store.getSelection(tenantA, registered.ref))?.model.health).toEqual(health);
  });

  it('retains both receipts for concurrent equal-time observations with unhealthy health', async () => {
    const registered = await syntheticConnection();
    const base = { ...registered.ref, checkedAt: '2024-01-02T00:00:00.000Z' };
    const passed = {
      ...base,
      id: randomUUID(),
      outcome: 'passed' as const,
      usage: { inputTokens: 1, outputTokens: 1 },
    };
    const failed = { ...base, id: randomUUID(), outcome: 'failed' as const, usage: null };
    await Promise.all([store.recordProbe(tenantA, passed), store.recordProbe(tenantA, failed)]);
    expect(
      (await store.listProbes(tenantA, registered.ref)).map((receipt) => receipt.id).sort(),
    ).toEqual([passed.id, failed.id].sort());
    expect((await store.getSelection(tenantA, registered.ref))?.model.health.status).toBe(
      'unhealthy',
    );
  });

  it('atomically retains bounded probe receipts, isolates tenants and rejects mutation and unsafe rollback', async () => {
    const registered = await syntheticConnection();
    const checkedAt = new Date().toISOString();
    const observation = {
      ...registered.ref,
      id: randomUUID(),
      checkedAt,
      outcome: 'passed' as const,
      usage: { inputTokens: 12, outputTokens: 4 },
    };
    await fixture.admin.query(`REVOKE INSERT ON "${schema}".model_probe_receipts FROM "${role}"`);
    try {
      await expect(store.recordProbe(tenantA, observation)).rejects.toMatchObject({
        reason: 'unavailable',
      });
      expect((await store.getSelection(tenantA, registered.ref))?.model.health.status).toBe(
        'unknown',
      );
      expect(await store.listProbes(tenantA, registered.ref)).toEqual([]);
    } finally {
      await fixture.admin.query(`GRANT INSERT ON "${schema}".model_probe_receipts TO "${role}"`);
    }
    await store.recordProbe(tenantA, observation);
    const receipts = await store.listProbes(tenantA, registered.ref);
    expect(receipts).toEqual([
      {
        ...observation,
        profile: 'ctr-provider-text-json/v1',
        evidence: 'adapter-invocation',
        transportProvenance: 'unattested',
        checks: [
          'invalid_request_rejection',
          'pre_cancel_rejection',
          'structured_invoke',
          'stream_completion',
        ],
        unsupported: ['tool_calls'],
        notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
      },
    ]);
    await expect(store.recordProbe(tenantA, observation)).rejects.toMatchObject({
      reason: 'conflict',
    });
    await expect(
      store.recordProbe(tenantA, { ...observation, outcome: 'failed', usage: null }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(await store.listProbes(tenantA, registered.ref)).toEqual(receipts);
    expect(await store.listProbes(tenantB, registered.ref)).toEqual([]);
    expect((await store.getSelection(tenantA, registered.ref))?.model.health.status).toBe(
      'healthy',
    );
    await expect(
      store.recordProbe(tenantA, {
        ...registered.ref,
        id: randomUUID(),
        checkedAt,
        outcome: 'failed',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(
      direct(
        directPool,
        tenantA,
        `INSERT INTO model_probe_receipts (tenant_id,id,model_id,model_version,checked_at,outcome,profile,evidence,transport_provenance,input_tokens,output_tokens) VALUES ($1,$2,$3,$4,'infinity','passed','ctr-provider-text-json/v1','adapter-invocation','unattested',1,1)`,
        [tenantA, randomUUID(), registered.ref.modelId, registered.ref.modelVersion],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      fixture.admin.query(`DELETE FROM "${schema}".model_probe_receipts`),
    ).rejects.toThrow();
    await expect(
      fixture.admin.query(`TRUNCATE "${schema}".model_probe_receipts`),
    ).rejects.toThrow();
    const down = await readFile(
      new URL('../migrations/0065_model_probe_receipts.down.sql', import.meta.url),
      'utf8',
    );
    const owner = await fixture.worker.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(
        "SELECT set_config('search_path',$1,true),set_config('app.tenant_id',$2,true)",
        [`"${schema}", public`, tenantB],
      );
      expect(
        (await owner.query('SELECT count(*)::int AS n FROM model_probe_receipts')).rows[0].n,
      ).toBe(0);
      await expect(owner.query(down)).rejects.toMatchObject({ code: '23514' });
      await owner.query('ROLLBACK');
    } finally {
      owner.release();
    }
    expect(await store.listProbes(tenantA, registered.ref)).toEqual(receipts);
    const failure = {
      ...registered.ref,
      id: randomUUID(),
      checkedAt: new Date(Date.parse(checkedAt) + 1).toISOString(),
      outcome: 'failed' as const,
      usage: null,
    };
    await store.recordProbe(tenantA, failure);
    expect((await store.listProbes(tenantA, registered.ref))[0]).toEqual({
      ...failure,
      profile: 'ctr-provider-text-json/v1',
      evidence: 'adapter-invocation',
      transportProvenance: 'unattested',
      checks: [],
      unsupported: ['tool_calls'],
      notExercised: ['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention'],
    });
    expect((await store.getSelection(tenantA, registered.ref))?.model.health.status).toBe(
      'unhealthy',
    );
  });
});
