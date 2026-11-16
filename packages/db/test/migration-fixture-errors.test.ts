import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';
import type { InverseCleanupDiagnostics } from './support/inverse-cleanup-diagnostics.js';
import { withMigrationFixture } from './support/migration-fixture.js';

vi.mock('./support/disposable-postgres.js', () => ({
  startDisposablePostgres: vi.fn(),
}));

function clusterFixture() {
  const query = vi.fn(async (_sql: string) => ({ rows: [], rowCount: 0 }));
  const client = {
    query: vi.fn(async (_sql: string) => ({ rows: [], rowCount: 0 })),
    release: vi.fn(),
  };
  const admin = { query, connect: vi.fn(async () => client) };
  const worker = {};
  const operations = {};
  const close = vi.fn(async () => {});
  const cleanupPhases = () => [];
  const cluster = { schema: 'fixture_schema', admin, worker, operations, close, cleanupPhases };
  vi.mocked(startDisposablePostgres).mockResolvedValue(
    cluster as unknown as Awaited<ReturnType<typeof startDisposablePostgres>>,
  );
  return { cluster, query, client, close };
}

// A rejection may itself be undefined, so distinguish it from fulfillment explicitly.
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  const outcome = await promise.then(
    (value) => ({ rejected: false as const, value }),
    (value: unknown) => ({ rejected: true as const, value }),
  );
  expect(outcome.rejected).toBe(true);
  return outcome.value;
}

describe('migration fixture startup failures', () => {
  beforeEach(() => vi.resetAllMocks());

  it.each([
    ['schema setup', 1],
    ['helper setup', 3],
    ['initial role state', 7],
  ] as const)('closes once and preserves the %s failure', async (_phase, failAt) => {
    const { query, close } = clusterFixture();
    const original = { phase: _phase };
    query.mockImplementationOnce(async () => {
      if (failAt === 1) throw original;
      return { rows: [], rowCount: 0 };
    });
    for (let index = 2; index <= failAt; index++) {
      query.mockImplementationOnce(async () => {
        if (index === failAt) throw original;
        return { rows: [], rowCount: 0 };
      });
    }
    const use = vi.fn(async () => 'unused');
    expect(await rejection(withMigrationFixture('unused', use))).toBe(original);
    expect(query).toHaveBeenCalledTimes(failAt);
    expect(close).toHaveBeenCalledOnce();
    expect(use).not.toHaveBeenCalled();
  });

  it('closes when the diagnostics observer throws before any query', async () => {
    const { cluster, query, close } = clusterFixture();
    const original = new Error('observer failed');
    const observe = vi.fn(() => {
      throw original;
    });
    const diagnostics = { observe } as unknown as InverseCleanupDiagnostics;
    const use = vi.fn(async () => 'unused');
    expect(await rejection(withMigrationFixture('unused', use, diagnostics))).toBe(original);
    expect(observe).toHaveBeenCalledWith(cluster.cleanupPhases);
    expect(query).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(use).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, { close: 'failed' }],
    [{ startup: 'failed' }, undefined],
    ['startup failed', 0],
  ])('retains both arbitrary startup and close failures in order', async (original, closeError) => {
    const { query, close } = clusterFixture();
    query.mockImplementationOnce(async () => {
      throw original;
    });
    close.mockImplementationOnce(async () => {
      throw closeError;
    });
    const use = vi.fn(async () => 'unused');
    const error = await rejection(withMigrationFixture('unused', use));
    expect(error).toBeInstanceOf(AggregateError);
    const errors = (error as AggregateError).errors;
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBe(original);
    expect(errors[1]).toBe(closeError);
    expect(Object.prototype.hasOwnProperty.call(error, 'cause')).toBe(true);
    expect((error as AggregateError).cause).toBe(closeError);
    expect(close).toHaveBeenCalledOnce();
    expect(use).not.toHaveBeenCalled();
  });

  it('preserves an undefined startup rejection when close succeeds', async () => {
    const { query, close } = clusterFixture();
    query.mockImplementationOnce(async () => {
      throw undefined;
    });
    const use = vi.fn(async () => 'unused');
    expect(await rejection(withMigrationFixture('unused', use))).toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
    expect(use).not.toHaveBeenCalled();
  });

  it('returns the callback result and cleans up once after successful startup', async () => {
    const { cluster, query, client, close } = clusterFixture();
    const result = {};
    const use = vi.fn(
      async (fixture: Parameters<Parameters<typeof withMigrationFixture>[1]>[0]) => {
        expect(fixture.schema).toBe(cluster.schema);
        expect(fixture.pool).toBe(cluster.worker);
        return result;
      },
    );
    expect(await withMigrationFixture('unused', use)).toBe(result);
    expect(query).toHaveBeenCalledTimes(7);
    expect(use).toHaveBeenCalledOnce();
    expect(cluster.admin.connect).toHaveBeenCalledOnce();
    expect(client.query).toHaveBeenCalledTimes(3);
    expect(client.release).toHaveBeenCalledWith(true);
    expect(close).toHaveBeenCalledOnce();
  });

  it('still exposes a close-only failure after a successful callback', async () => {
    const { close } = clusterFixture();
    const closeError = { close: 'failed' };
    close.mockImplementationOnce(async () => {
      throw closeError;
    });
    const use = vi.fn(async () => 'result');
    expect(await rejection(withMigrationFixture('unused', use))).toBe(closeError);
    expect(use).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});
