import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyStoredCapture } from '../src/stored-capture-verifier.js';
import { openAdmittedCaptureReader } from '../src/admitted-capture-reader.js';

const fake = vi.hoisted(() => ({ query: vi.fn(), release: vi.fn(), end: vi.fn(), connect: vi.fn() }));
vi.mock('pg', () => ({ Pool: class { on() {} connect = fake.connect; end = fake.end; } }));
vi.mock('../src/tenant-database.js', () => ({ assertTenantRole: async () => {} }));
const tenantId = '11111111-1111-4111-8111-111111111111';
const runId = '22222222-2222-4222-8222-222222222222';
const head = 'a'.repeat(40);
const request = { tenantId, runId, expectedHeadSha: head };
const binding = { app: 'review' as const, installationId: 1, repositoryId: 2, githubAppId: 3, owner: 'org', repo: 'repo' };
const value = { schemaVersion: 1, app: 'review', installationId: 1, repositoryId: 2, owner: 'org', repo: 'repo', pullNumber: 4, headSha: head, baseSha: 'b'.repeat(40), mergeBaseSha: 'c'.repeat(40), files: [], diff: 'é\n' };
const document = JSON.stringify(value);
const hash = createHash('sha256').update(document).digest('hex');

describe('stored capture canonical verifier', () => {
  it('accepts exact canonical multibyte bytes and rejects mismatched hash, binding and JSON text', () => {
    const context = { tenantId, pullNumber: 4, expectedHeadSha: head };
    expect(() => verifyStoredCapture(document, hash, binding, context)).not.toThrow();
    expect(() => verifyStoredCapture(document, '0'.repeat(64), binding, context)).toThrow();
    expect(() => verifyStoredCapture(document, hash, { ...binding, repositoryId: 9 }, context)).toThrow();
    expect(() => verifyStoredCapture(document + ' ', createHash('sha256').update(document + ' ').digest('hex'), binding, context)).toThrow();
    const duplicate = document.replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1');
    expect(() => verifyStoredCapture(duplicate, createHash('sha256').update(duplicate).digest('hex'), binding, context)).toThrow();
  });
});

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
function client() { return { query: fake.query, release: fake.release, on: vi.fn(), removeListener: vi.fn() }; }

describe('public reader ownership with synthetic client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.connect.mockResolvedValue(client()); fake.end.mockResolvedValue(undefined);
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
      if (sql === 'ROLLBACK') return { command: 'ROLLBACK', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
  });
  it('holds the lease through a delayed query and rejects concurrent admission', async () => {
    let resolveRead!: (value: { rows: never[] }) => void;
    const delayed = new Promise<{ rows: never[] }>((resolve) => { resolveRead = resolve; });
    fake.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM "private_schema".review_runs')) return delayed;
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = openAdmittedCaptureReader({ connectionString: 'postgres://local', schema: 'private_schema' });
    const pending = reader.read(request); await vi.waitFor(() => expect(fake.query.mock.calls.some(([sql]) => String(sql).includes('FROM "private_schema".review_runs'))).toBe(true));
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.release).not.toHaveBeenCalled(); resolveRead({ rows: [] });
    await expect(pending).rejects.toMatchObject({ reason: 'not_ready' }); expect(fake.release).toHaveBeenCalledOnce();
    await reader.close();
  });
  it('retains admission while checkout is unresolved and close awaits it', async () => {
    const gate = deferred<ReturnType<typeof client>>(); fake.connect.mockReturnValue(gate.promise);
    const reader = openAdmittedCaptureReader({ connectionString: 'postgres://local', schema: 'private_schema' });
    const pending = reader.read(request); const done = reader.close();
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.release).not.toHaveBeenCalled(); expect(fake.end).not.toHaveBeenCalled();
    gate.resolve(client()); await expect(pending).rejects.toMatchObject({ reason: 'not_ready' });
    await done; expect(fake.end).toHaveBeenCalledOnce();
  });
  it('awaits commit before reset, release and not_ready', async () => {
    const gate = deferred<{ command: string; rows: never[] }>();
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'COMMIT') return gate.promise;
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = openAdmittedCaptureReader({ connectionString: 'postgres://local', schema: 'private_schema' });
    const pending = reader.read(request); await vi.waitFor(() => expect(fake.query).toHaveBeenCalledWith('COMMIT'));
    expect(fake.release).not.toHaveBeenCalled(); gate.resolve({ command: 'COMMIT', rows: [] });
    await expect(pending).rejects.toMatchObject({ reason: 'not_ready' }); await reader.close();
  });
  it('awaits rollback on query failure before discarding the client', async () => {
    const gate = deferred<{ command: string; rows: never[] }>();
    fake.query.mockImplementation(async (sql: string) => {
      if (sql.includes('FROM "private_schema".review_runs')) throw Error('private query detail');
      if (sql === 'ROLLBACK') return gate.promise;
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = openAdmittedCaptureReader({ connectionString: 'postgres://local', schema: 'private_schema' });
    const pending = reader.read(request); await vi.waitFor(() => expect(fake.query).toHaveBeenCalledWith('ROLLBACK'));
    expect(fake.release).not.toHaveBeenCalled(); gate.resolve({ command: 'ROLLBACK', rows: [] });
    await expect(pending).rejects.toMatchObject({ reason: 'unavailable', message: 'Admitted capture unavailable' });
    expect(fake.release).toHaveBeenCalledWith(true); await reader.close();
  });
  it('discards after an ordinary release fault', async () => {
    fake.release.mockImplementationOnce(() => { throw Error('private release detail'); });
    const reader = openAdmittedCaptureReader({ connectionString: 'postgres://local', schema: 'private_schema' });
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(fake.release).toHaveBeenCalledWith(true); await reader.close();
  });
  it('discards on failed reset after commit without reporting not_ready', async () => {
    let discards = 0;
    fake.query.mockImplementation(async (sql: string) => {
      if (sql === 'DISCARD ALL' && ++discards === 2) throw Error('private details');
      if (sql === 'DISCARD ALL') return { command: 'DISCARD', rows: [] };
      if (sql.startsWith('SET LOCAL')) return { command: 'SET', rows: [] };
      if (sql === 'BEGIN READ ONLY') return { command: 'BEGIN', rows: [] };
      if (sql === 'COMMIT') return { command: 'COMMIT', rows: [] };
      if (sql.includes('set_config')) return { rows: [{ value: tenantId }] };
      return { rows: [] };
    });
    const reader = openAdmittedCaptureReader({ connectionString: 'postgres://local', schema: 'private_schema' });
    await expect(reader.read(request)).rejects.toMatchObject({ reason: 'unavailable', message: 'Admitted capture unavailable' });
    expect(fake.release).toHaveBeenCalledWith(true); await reader.close();
  });
});
