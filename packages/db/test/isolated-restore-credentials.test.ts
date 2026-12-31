import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import type { DisposablePostgres } from './support/disposable-postgres.js';
import { runIsolatedRestoreDrill } from './support/isolated-restore-drill.js';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof childProcess>()),
  spawn: spawnMock,
}));

it('restores the archive using the target admin connection and credentials', async () => {
  spawnMock.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough() });
    process.nextTick(() => child.emit('close', 0, null));
    return child;
  });
  const worker = {
    options: {
      host: 'source',
      port: 1234,
      database: 'postgres',
      user: 'worker',
      password: 'worker-password',
    },
    query: vi.fn(async (sql: string) =>
      sql.startsWith('SELECT committed_at') ? { rows: [{ committed_at: new Date() }] } : {},
    ),
  };
  const admin = {
    options: {
      host: 'target',
      port: 5678,
      database: 'postgres',
      user: 'admin',
      password: 'admin-password',
    },
    query: vi.fn(async (sql: string) => {
      if (sql.includes('pg_catalog.pg_constraint'))
        return {
          rows: [
            { table_name: 'drill_child', constraint_type: 'c' },
            { table_name: 'drill_child', constraint_type: 'f' },
            { table_name: 'drill_child', constraint_type: 'p' },
            { table_name: 'drill_parent', constraint_type: 'p' },
            { table_name: 'drill_parent', constraint_type: 'u' },
          ],
        };
      if (sql.includes('count(*)')) return { rows: [{ count: '2' }] };
      return { rowCount: sql.includes('after-backup') ? 0 : 1 };
    }),
  };
  const source = { schema: 'fixture', worker } as unknown as DisposablePostgres;
  const target = {
    admin,
    worker: { options: { ...admin.options, user: 'worker', password: 'worker-password' } },
  } as unknown as DisposablePostgres;
  await runIsolatedRestoreDrill(source, target);
  expect(spawnMock).toHaveBeenCalledTimes(2);
  const [command, args, options] = spawnMock.mock.calls[1]!;
  expect(command).toMatch(/pg_restore$/);
  expect(args).toEqual(
    expect.arrayContaining([
      '--host',
      'target',
      '--port',
      '5678',
      '--username',
      'admin',
      '--dbname',
      'postgres',
      '--no-owner',
      '--no-privileges',
    ]),
  );
  expect(options.env.PGPASSWORD).toBe('admin-password');
});
