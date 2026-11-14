import { describe, expect, it, vi } from 'vitest';
import { cleanupSchemas, closePools } from './support/billing-cleanup.js';

describe('billing fixture cleanup', () => {
  it('drops every temporary schema, retaining the shared schema until final cleanup', async () => {
    const schemas = ['fixtures_aa', 'fixtures_bb', 'unmigrated_cc'];
    const query = vi.fn(async (_sql: string) => ({}));
    // The cleanup helper only needs query, not a live connection.
    const pool = { query } as unknown as Parameters<typeof cleanupSchemas>[0];
    await cleanupSchemas(pool, schemas, 'fixtures_aa');
    expect(query.mock.calls.map((call) => call[0])).toEqual([
      'DROP SCHEMA IF EXISTS "fixtures_bb" CASCADE',
      'DROP SCHEMA IF EXISTS "unmigrated_cc" CASCADE',
    ]);
    expect(schemas).toEqual(['fixtures_aa']);
    await cleanupSchemas(pool, schemas);
    expect(schemas).toEqual([]);
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('attempts later drops after a failure and retries the failed schema', async () => {
    const failure = new Error('drop failed');
    const schemas = ['fixtures_aa', 'fixtures_bb'];
    const query = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue({});
    const pool = { query } as unknown as Parameters<typeof cleanupSchemas>[0];
    await expect(cleanupSchemas(pool, schemas)).rejects.toMatchObject({ errors: [failure] });
    expect(query).toHaveBeenCalledTimes(2);
    expect(schemas).toEqual(['fixtures_aa']);
    await cleanupSchemas(pool, schemas);
    expect(schemas).toEqual([]);
  });

  it('attempts to close every pool and reports failures', async () => {
    const failure = new Error('close failed');
    const first = vi.fn().mockRejectedValue(failure);
    const second = vi.fn().mockResolvedValue(undefined);
    await expect(closePools([{ end: first }, { end: second }])).rejects.toMatchObject({
      errors: [failure],
    });
    expect(second).toHaveBeenCalledOnce();
  });
});
