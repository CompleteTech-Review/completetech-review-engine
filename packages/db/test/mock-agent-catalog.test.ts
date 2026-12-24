import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canonicalManifest } from '../src/agent-manifest-canonical.js';

const mock = vi.hoisted(() => ({
  config: undefined as unknown,
  client: { query: vi.fn(), release: vi.fn(), on: vi.fn() },
  connect: vi.fn(),
  end: vi.fn(),
}));
vi.mock('pg', () => ({
  Pool: class {
    constructor(config: unknown) {
      mock.config = config;
    }
    on() {}
    connect = mock.connect;
    end = mock.end;
  },
}));
import { openMockAgentCatalog } from '../src/mock-agent-catalog.js';
const options = {
  tenantConnectionString: 'postgresql://tenant:secret@localhost:5432/review?sslmode=require',
  schema: 'ctr',
  observer: { user: 'observer', password: 'observer-secret' },
  timeoutMs: 100,
};
const ref = { key: 'mock-reviewer', version: '1.0.0' };
const document = {
  schemaVersion: 1,
  ...ref,
  name: 'Mock Reviewer',
  scope: 'offline fixture',
  disciplines: ['correctness'],
  applicability: { paths: ['**/*.ts'], languages: ['typescript'], changeSignals: [] },
  evidenceByTier: { '0': [], '1': [], '2': [] },
  rubricRef: { key: 'test-rubric', version: '1.0.0' },
  interviewRubricRef: null,
  severityMap: {},
  budgetWeight: 1,
  budget: { maxTurns: 1, maxInputTokens: 1, maxOutputTokens: 1, timeoutMs: 1 },
  fusion: { eligible: false, attribution: 'per-agent' },
  defaultPreset: { key: 'test-preset', version: '1.0.0' },
  workflowRef: { key: 'test-workflow', version: '1.0.0' },
  outputs: ['findings'],
};
const row = {
  id: '33333333-3333-3333-3333-333333333333',
  ...ref,
  name: document.name,
  document,
  checksum: canonicalManifest(document).checksum,
};
beforeEach(() => {
  vi.clearAllMocks();
  mock.connect.mockResolvedValue(mock.client);
  mock.end.mockResolvedValue(undefined);
  mock.client.query
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ safe: true }] })
    .mockResolvedValueOnce({ rows: [row] });
});
describe('mock catalog reader', () => {
  it('derives endpoint and database and replaces only credentials', async () => {
    const reader = openMockAgentCatalog(options);
    const config = mock.config as { connectionString: string; statement_timeout: number };
    const url = new URL(config.connectionString);
    expect([url.hostname, url.port, url.pathname, url.search, url.username, url.password]).toEqual([
      'localhost',
      '5432',
      '/review',
      '?sslmode=require',
      'observer',
      'observer-secret',
    ]);
    expect(config.statement_timeout).toBe(100);
    await expect(reader.load(ref)).resolves.toMatchObject(row);
    expect(mock.client.query.mock.calls[1]![0]).toContain('pg_catalog.pg_auth_members');
    expect(mock.client.query.mock.calls[1]![0]).toContain('has_any_column_privilege');
    expect(mock.client.query.mock.calls[2]![0]).toContain('"ctr".agent_manifests');
    expect(mock.client.release).toHaveBeenCalledWith(false);
    await reader.close();
  });
  it.each([
    '?host=other',
    '?dbname=other',
    '?user=other',
    '?options=-crole=x',
    '?sslmode=require&sslmode=disable',
  ])('rejects ambiguous URL %s', (suffix) => {
    expect(() =>
      openMockAgentCatalog({
        ...options,
        tenantConnectionString: 'postgresql://tenant@localhost/db' + suffix,
      }),
    ).toThrowError(/invalid_options/);
  });
  it('retains a single local Unix socket endpoint from the tenant URI', async () => {
    const uri = 'postgresql://tenant@localhost/postgres?host=%2Ftmp%2Fpg-test&port=5433';
    const reader = openMockAgentCatalog({ ...options, tenantConnectionString: uri });
    const configured = new URL((mock.config as { connectionString: string }).connectionString);
    expect(configured.searchParams.get('host')).toBe('/tmp/pg-test');
    expect(configured.searchParams.get('port')).toBe('5433');
    await reader.load(ref);
    await reader.close();
  });
  it.each([
    '?host=%2Ftmp%2Fsocket',
    '?host=example.com&port=5432',
    '?host=%2Ftmp%2Fa&host=%2Ftmp%2Fb&port=5432',
    '?host=%2Ftmp%2F..%2Fa&port=5432',
  ])('rejects ambiguous socket URI %s', (suffix) => {
    expect(() =>
      openMockAgentCatalog({
        ...options,
        tenantConnectionString: 'postgresql://tenant@localhost/db' + suffix,
      }),
    ).toThrowError(/invalid_options/);
  });
  it('fails closed for unsafe roles before reading catalog', async () => {
    mock.client.query
      .mockReset()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ safe: false }] });
    const reader = openMockAgentCatalog(options);
    await expect(reader.load(ref)).rejects.toMatchObject({ reason: 'unsafe_role' });
    expect(mock.client.query).toHaveBeenCalledTimes(2);
    await reader.close();
  });
  it('rejects mismatched catalog content', async () => {
    mock.client.query
      .mockReset()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ safe: true }] })
      .mockResolvedValueOnce({ rows: [{ ...row, checksum: 'f'.repeat(64) }] });
    const reader = openMockAgentCatalog(options);
    await expect(reader.load(ref)).rejects.toMatchObject({ reason: 'unverified' });
    await reader.close();
  });
  it('cancels an active query and destroys the connection', async () => {
    mock.client.query
      .mockReset()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ safe: true }] })
      .mockImplementationOnce(() => new Promise(() => {}));
    const controller = new AbortController();
    const reader = openMockAgentCatalog(options);
    const operation = reader.load(ref, controller.signal);
    await vi.waitFor(() => expect(mock.client.query).toHaveBeenCalledTimes(3));
    controller.abort();
    await expect(operation).rejects.toMatchObject({ reason: 'unavailable' });
    expect(mock.client.release).toHaveBeenCalledWith(true);
    await reader.close();
  });
  it('bounds a stalled checkout and fails closed after close', async () => {
    mock.connect.mockImplementation(() => new Promise(() => {}));
    const reader = openMockAgentCatalog(options);
    await expect(reader.load(ref)).rejects.toMatchObject({ reason: 'unavailable' });
    await reader.close();
    await expect(reader.load(ref)).rejects.toMatchObject({ reason: 'unavailable' });
  });
  it('does not expose driver errors or credentials', async () => {
    mock.connect.mockRejectedValue(new Error('postgresql://observer:observer-secret@localhost'));
    const reader = openMockAgentCatalog(options);
    await expect(reader.load(ref)).rejects.toThrow('Mock agent catalog unavailable');
    await reader.close();
  });
  it('discards connections that arrive after cancellation', async () => {
    let finish!: (client: typeof mock.client) => void;
    mock.connect.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const controller = new AbortController();
    const reader = openMockAgentCatalog(options);
    const operation = reader.load(ref, controller.signal);
    controller.abort();
    await expect(operation).rejects.toMatchObject({ reason: 'unavailable' });
    finish(mock.client);
    await vi.waitFor(() => expect(mock.client.release).toHaveBeenCalledWith(true));
    expect(mock.client.query).not.toHaveBeenCalled();
    await reader.close();
  });
});
