import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, type PoolClient, type PoolConfig } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverMigrations, MIGRATION_LOCK } from '../src/migrations.js';
import { inverseCleanupDiagnostics } from './support/inverse-cleanup-diagnostics.js';
import {
  startSharedMigrationCluster,
  type SharedMigrationCluster,
} from './support/migration-fixture.js';

const fixtureTestsEnabled = Boolean(
  process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS'],
);

const repositoryMigrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const repositoryMigrations = discoverMigrations(repositoryMigrationsDir);

function copyMigrationPair(sourceDir: string, targetDir: string, sqlFile: string): void {
  const downFile = sqlFile.replace(/\.sql$/, '.down.sql');
  copyFileSync(join(sourceDir, sqlFile), join(targetDir, sqlFile));
  copyFileSync(join(sourceDir, downFile), join(targetDir, downFile));
}

describe.skipIf(!fixtureTestsEnabled)(
  'shared migration cluster isolation and negative controls',
  { concurrent: false },
  () => {
    let cluster: SharedMigrationCluster | undefined;

    beforeAll(async () => {
      cluster = await startSharedMigrationCluster();
    }, 30_000);

    afterAll(async () => {
      const active = cluster;
      cluster = undefined;
      await active?.close();
    }, 30_000);

    const requireCluster = (): SharedMigrationCluster => {
      if (!cluster) throw new Error('shared migration cluster not initialized');
      return cluster;
    };

    it('rejects non-empty rollback for repository migration 0009 (contains data)', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-0009-'));
      try {
        const idx = repositoryMigrations.findIndex((m) => m.version === '0009');
        expect(idx).toBeGreaterThanOrEqual(0);
        for (const migration of repositoryMigrations.slice(0, idx + 1)) {
          copyMigrationPair(repositoryMigrationsDir, directory, migration.name);
        }
        await requireCluster().withFixture(directory, async (fixture) => {
          await fixture.up();
          await fixture.pool.query(
            `INSERT INTO "${fixture.schema}".tenants (slug, name) VALUES ('example', 'Example')`,
          );
          await expect(fixture.down()).rejects.toThrow('contains data');
          await fixture.pool.query(`DELETE FROM "${fixture.schema}".tenants`);
          await fixture.down();
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('rejects missing .down.sql for repository migration >=0015 and preserves applied catalog', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-0015-'));
      try {
        const idx = repositoryMigrations.findIndex((m) => m.version === '0015');
        expect(idx).toBeGreaterThanOrEqual(0);
        for (const migration of repositoryMigrations.slice(0, idx + 1)) {
          copyMigrationPair(repositoryMigrationsDir, directory, migration.name);
        }
        const downFile = repositoryMigrations[idx]!.name.replace(/\.sql$/, '.down.sql');
        await requireCluster().withFixture(directory, async (fixture) => {
          await fixture.up();
          const applied = await fixture.catalog();
          rmSync(join(directory, downFile));
          await expect(fixture.down(1)).rejects.toThrow(downFile);
          expect(await fixture.catalog()).toEqual(applied);
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it.each([
      ['table', 'CREATE TABLE leaked_item(id integer);', 'SELECT 1;', 'DROP TABLE leaked_item;'],
      [
        'view',
        'CREATE VIEW leaked_view AS SELECT id FROM base_item;',
        'SELECT 1;',
        'DROP VIEW leaked_view;',
      ],
      [
        'function',
        'CREATE FUNCTION leaked_fn() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;',
        'SELECT 1;',
        'DROP FUNCTION leaked_fn();',
      ],
      ['index', 'CREATE INDEX leaked_idx ON base_item(id);', 'SELECT 1;', 'DROP INDEX leaked_idx;'],
      [
        'column',
        'ALTER TABLE base_item ADD COLUMN extra text;',
        'SELECT 1;',
        'ALTER TABLE base_item DROP COLUMN extra;',
      ],
      [
        'comment',
        "COMMENT ON TABLE base_item IS 'added';",
        "COMMENT ON TABLE base_item IS 'leaked';",
        'COMMENT ON TABLE base_item IS NULL;',
      ],
    ] as const)(
      'detects deliberately leaked %s after one-step .down.sql and passes with a clean rollback',
      async (_kind, upSql, leakedDownSql, cleanDownSql) => {
        const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-leak-'));
        try {
          writeFileSync(join(directory, '0001_base.sql'), 'CREATE TABLE base_item(id integer);');
          writeFileSync(join(directory, '0001_base.down.sql'), 'DROP TABLE base_item;');
          await requireCluster().withFixture(directory, async (fixture) => {
            await fixture.up();
            const baseline = await fixture.catalog();
            writeFileSync(join(directory, '0002_leak.sql'), upSql);
            writeFileSync(join(directory, '0002_leak.down.sql'), leakedDownSql);
            await fixture.up();
            await fixture.down(1);
            expect(await fixture.catalog()).not.toEqual(baseline);

            // Clearing only the single leaked object restores the exact baseline, proving
            // the catalog diff above came solely from that object kind (non-vacuous check).
            const client = await fixture.pool.connect();
            try {
              await client.query(`SET search_path TO "${fixture.schema}", pg_catalog`);
              await client.query(cleanDownSql);
            } finally {
              await client.query('RESET search_path').catch(() => {});
              client.release();
            }
            expect(await fixture.catalog()).toEqual(baseline);

            // Pairing the migration with a clean inverse round-trips back to exact baseline.
            writeFileSync(join(directory, '0002_leak.down.sql'), cleanDownSql);
            await fixture.up();
            await fixture.down(1);
            expect(await fixture.catalog()).toEqual(baseline);
          });
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it.each([
      [
        'pg_authid password',
        "ALTER ROLE CURRENT_USER PASSWORD 'mutated_fixture_password'",
        'disposable migration role state changed',
      ],
      [
        'pg_db_role_setting role',
        "ALTER ROLE CURRENT_USER SET application_name = 'mutated'",
        'disposable migration role state changed',
      ],
      [
        'pg_default_acl',
        'ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO PUBLIC',
        'disposable migration role state changed',
      ],
    ] as const)(
      'catches %s mutation without contaminating a concurrent healthy case',
      async (_label, mutatingSql, expectedError) => {
        const dirFault = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-role-fault-'));
        const dirClean = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-role-clean-'));
        try {
          writeFileSync(join(dirFault, '0001_mutate.sql'), mutatingSql);
          writeFileSync(join(dirFault, '0001_mutate.down.sql'), 'SELECT 1;');
          writeFileSync(join(dirClean, '0001_clean.sql'), 'CREATE TABLE ok(id integer);');
          writeFileSync(join(dirClean, '0001_clean.down.sql'), 'DROP TABLE ok;');
          await Promise.all([
            requireCluster().withFixture(dirFault, async (fixture) => {
              await expect(fixture.up()).rejects.toThrow(expectedError);
              await expect(fixture.catalog()).rejects.toThrow('isolation preflight');
            }),
            requireCluster().withFixture(dirClean, async (fixture) => {
              const empty = await fixture.catalog();
              await fixture.up();
              await fixture.down();
              expect(await fixture.catalog()).toEqual(empty);
            }),
          ]);
        } finally {
          rmSync(dirFault, { recursive: true, force: true });
          rmSync(dirClean, { recursive: true, force: true });
        }
      },
    );

    it.each([
      [
        'pg_auth_members',
        async (admin: SharedMigrationCluster['admin'], role: string) => {
          await admin.query(`GRANT pg_read_all_data TO "${role}"`);
        },
      ],
      [
        'shobj_description',
        async (admin: SharedMigrationCluster['admin'], role: string) => {
          await admin.query(`COMMENT ON ROLE "${role}" IS 'mutated role comment'`);
        },
      ],
      [
        'pg_db_role_setting database',
        async (admin: SharedMigrationCluster['admin'], _role: string, database: string) => {
          await admin.query(`ALTER DATABASE "${database}" SET statement_timeout = 100`);
        },
      ],
    ] as const)(
      'catches admin-injected %s drift on preflight and cleans up cleanly',
      async (_label, mutate) => {
        const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-admin-role-'));
        try {
          writeFileSync(join(directory, '0001_ok.sql'), 'CREATE TABLE item(id integer);');
          writeFileSync(join(directory, '0001_ok.down.sql'), 'DROP TABLE item;');
          await requireCluster().withFixture(directory, async (fixture) => {
            const identity = await fixture.worker.query<{ role: string; db: string }>(
              'SELECT current_user AS role, current_database() AS db',
            );
            const { role, db } = identity.rows[0]!;
            await mutate(fixture.admin, role, db);
            await expect(fixture.catalog()).rejects.toThrow('isolation preflight');
          });
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
    );

    it('rejects large objects in up, down, and worker sessions and isolates them per database', async () => {
      const dirUp = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-lo-up-'));
      const dirDown = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-lo-down-'));
      const dirPeer = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-lo-peer-'));
      try {
        writeFileSync(join(dirUp, '0001_lo.sql'), 'SELECT lo_create(0);');
        writeFileSync(join(dirUp, '0001_lo.down.sql'), 'SELECT 1;');
        writeFileSync(join(dirDown, '0001_lo.sql'), 'CREATE TABLE item(id integer);');
        writeFileSync(join(dirDown, '0001_lo.down.sql'), 'SELECT lo_create(0);');
        writeFileSync(join(dirPeer, '0001_peer.sql'), 'CREATE TABLE peer(id integer);');
        writeFileSync(join(dirPeer, '0001_peer.down.sql'), 'DROP TABLE peer;');

        await requireCluster().withFixture(dirUp, async (fixture) => {
          await expect(fixture.up()).rejects.toThrow('unsupported large objects');
        });

        await Promise.all([
          requireCluster().withFixture(dirDown, async (fixture) => {
            await fixture.up();
            const before = await fixture.catalog();
            await expect(fixture.down()).rejects.toThrow('unsupported large objects');
            expect(await fixture.catalog()).toEqual(before);
            await fixture.worker.query('SELECT lo_create(0)');
            await expect(fixture.catalog()).rejects.toThrow('isolation preflight');
          }),
          requireCluster().withFixture(dirPeer, async (fixture) => {
            const empty = await fixture.catalog();
            await fixture.up();
            await fixture.down();
            expect(await fixture.catalog()).toEqual(empty);
          }),
        ]);
      } finally {
        rmSync(dirUp, { recursive: true, force: true });
        rmSync(dirDown, { recursive: true, force: true });
        rmSync(dirPeer, { recursive: true, force: true });
      }
    });

    it('detects btree_gist relocation and fixture-owned extensions without affecting subsequent cases', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-ext-'));
      try {
        writeFileSync(
          join(directory, '0001_ext.sql'),
          'CREATE EXTENSION IF NOT EXISTS btree_gist; CREATE TABLE item(id integer);',
        );
        writeFileSync(join(directory, '0001_ext.down.sql'), 'DROP TABLE item;');

        let rejectedDb = '';
        let rejectedRole = '';
        await expect(
          requireCluster().withFixture(directory, async (fixture) => {
            const identity = await fixture.worker.query<{ db: string; role: string }>(
              'SELECT current_database() AS db, current_user AS role',
            );
            rejectedDb = identity.rows[0]!.db;
            rejectedRole = identity.rows[0]!.role;
            await fixture.admin.query(`ALTER EXTENSION btree_gist SET SCHEMA "${fixture.schema}"`);
            await expect(fixture.up()).rejects.toThrow(
              'extension btree_gist must already exist in public or pg_catalog',
            );
            await expect(fixture.catalog()).rejects.toThrow('fixture owns an extension');
          }),
        ).rejects.toThrow('fixture owns extension btree_gist; refusing cleanup');

        expect(rejectedDb).toMatch(/^ctr_db_[a-f0-9]{32}$/);
        expect(rejectedRole).toMatch(/^ctr_role_[a-f0-9]{32}$/);
        expect(
          (
            await requireCluster().admin.query(
              'SELECT 1 FROM pg_catalog.pg_database WHERE datname = $1',
              [rejectedDb],
            )
          ).rowCount,
        ).toBe(0);
        expect(
          (
            await requireCluster().admin.query(
              'SELECT 1 FROM pg_catalog.pg_authid WHERE rolname = $1',
              [rejectedRole],
            )
          ).rowCount,
        ).toBe(0);

        // A subsequent fixture still receives a clean template clone with btree_gist in public.
        await requireCluster().withFixture(directory, async (fixture) => {
          const ext = await fixture.admin.query<{ nspname: string }>(
            "SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'btree_gist'",
          );
          expect(ext.rows).toEqual([{ nspname: 'public' }]);
          await fixture.up();
          await fixture.down();
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('isolates per-case databases, roles, advisory locks, and caller PGOPTIONS', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-iso-'));
      const priorPgOptions = process.env['PGOPTIONS'];
      try {
        writeFileSync(
          join(directory, '0001_item.sql'),
          "CREATE TABLE item(t timestamptz DEFAULT '2020-01-01 00:00:00+00', i interval DEFAULT '1 day 02:00:00');",
        );
        writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');

        // 1. Cross-database access between two concurrent per-case roles fails closed with 42501,
        //    and MIGRATION_LOCK advisory locks remain independent per database.
        await requireCluster().withFixture(directory, async (caseA) => {
          const dbA = String((caseA.worker.options as PoolConfig).database);
          const lockA = await caseA.worker.connect();
          try {
            const gotA = await lockA.query<{ got: boolean }>(
              'SELECT pg_try_advisory_lock($1::bigint) AS got',
              [MIGRATION_LOCK],
            );
            expect(gotA.rows[0]?.got).toBe(true);

            await requireCluster().withFixture(directory, async (caseB) => {
              const optsB = caseB.worker.options as PoolConfig;
              const crossClient = new Client({
                host: optsB.host,
                port: optsB.port,
                user: optsB.user,
                password: optsB.password,
                ssl: false,
                database: dbA,
              });
              try {
                await expect(crossClient.connect()).rejects.toMatchObject({ code: '42501' });
              } finally {
                await crossClient.end().catch(() => {});
              }

              const gotB = await caseB.worker.query<{ got: boolean }>(
                'SELECT pg_try_advisory_lock($1::bigint) AS got',
                [MIGRATION_LOCK],
              );
              expect(gotB.rows[0]?.got).toBe(true);
              await caseB.worker.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK]);
            });
          } finally {
            await lockA.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK]);
            lockA.release();
          }
        });

        // 2. Caller PGOPTIONS does not perturb canonical catalog capture.
        delete process.env['PGOPTIONS'];
        const cleanCatalog = await requireCluster().withFixture(directory, async (fixture) => {
          await fixture.up();
          return fixture.catalog();
        });
        process.env['PGOPTIONS'] = '-c TimeZone=Asia/Tokyo -c IntervalStyle=sql_standard';
        const contaminatedCatalog = await requireCluster().withFixture(
          directory,
          async (fixture) => {
            await fixture.up();
            return fixture.catalog();
          },
        );
        // Compare normalized without the per-case role name (each case owns its own role).
        const normalizeRole = (raw: string) => raw.replaceAll(/ctr_role_[a-f0-9]{32}/g, '<role>');
        expect(normalizeRole(contaminatedCatalog)).toEqual(normalizeRole(cleanCatalog));
      } finally {
        if (priorPgOptions === undefined) delete process.env['PGOPTIONS'];
        else process.env['PGOPTIONS'] = priorPgOptions;
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('bounds retained table-lock cleanup and reports allowlisted cleanup phases', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-lock-'));
      let held: PoolClient | undefined;
      const reports: unknown[] = [];
      let triggerFailure: (() => void) | undefined;
      const diagnostics = inverseCleanupDiagnostics(
        (callback) => {
          triggerFailure = callback;
        },
        () => performance.now(),
        (report) => reports.push(report),
      );
      try {
        writeFileSync(join(directory, '0001_item.sql'), 'CREATE TABLE item(id integer);');
        writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
        const error: unknown = await requireCluster()
          .withFixture(
            directory,
            async (fixture) => {
              await fixture.up();
              held = await fixture.worker.connect();
              await held.query('BEGIN');
              await held.query(`LOCK TABLE "${fixture.schema}".item IN ACCESS SHARE MODE`);
              triggerFailure?.();
            },
            diagnostics,
          )
          .catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(AggregateError);
        const messages = (error as AggregateError).errors.map((e: unknown) => String(e));
        expect(messages.some((m) => m.includes('lock timeout'))).toBe(true);
        expect(messages.some((m) => m.includes('connections were not released'))).toBe(true);
        expect(reports).toContainEqual(
          expect.objectContaining({
            event: 'cleanup-settled',
            phases: expect.arrayContaining([
              expect.objectContaining({ phase: 'case-pools-close' }),
              expect.objectContaining({ phase: 'case-database-drop' }),
              expect.objectContaining({ phase: 'case-role-drop' }),
            ]),
          }),
        );
      } finally {
        held?.release(true);
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('detects column option drift while normalizing PostgreSQL 16 pg_attver markers', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-attopt-'));
      try {
        writeFileSync(
          join(directory, '0001_item.sql'),
          'CREATE TABLE item(id integer, value integer);',
        );
        writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
        await requireCluster().withFixture(directory, async (fixture) => {
          await fixture.up();
          const baseline = await fixture.catalog();
          await fixture.pool.query(
            `ALTER TABLE "${fixture.schema}".item ALTER COLUMN value SET (n_distinct = 1)`,
          );
          expect(await fixture.catalog()).not.toEqual(baseline);
          await fixture.pool.query(
            `ALTER TABLE "${fixture.schema}".item ALTER COLUMN value RESET (n_distinct)`,
          );
          expect(await fixture.catalog()).toEqual(baseline);
          await fixture.down();
          await fixture.up();
          expect(await fixture.catalog()).toEqual(baseline);
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('fails closed on cluster-global state drift at close while still disposing the cluster root', async () => {
      const isolated = await startSharedMigrationCluster();
      const root = dirname(String(isolated.admin.options.host));
      await isolated.admin.query('CREATE ROLE stray_leaked_cluster_role');
      await expect(isolated.close()).rejects.toThrow(
        'shared migration cluster global state drifted',
      );
      expect(existsSync(root)).toBe(false);
      await expect(isolated.withFixture(repositoryMigrationsDir, async () => {})).rejects.toThrow(
        'shared migration cluster is closing or closed',
      );
    });

    it('fails closed and force-disposes when closed while a fixture is still active', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-active-'));
      try {
        writeFileSync(join(directory, '0001_item.sql'), 'CREATE TABLE item(id integer);');
        writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
        const isolated = await startSharedMigrationCluster();
        const root = dirname(String(isolated.admin.options.host));
        let resolveEntered!: () => void;
        let rejectEntered!: (error: unknown) => void;
        const entered = new Promise<void>((resolve, reject) => {
          resolveEntered = resolve;
          rejectEntered = reject;
        });
        let releaseFixture: (() => void) | undefined;
        const fixtureRun = isolated
          .withFixture(directory, async (fixture) => {
            await fixture.up();
            resolveEntered();
            await new Promise<void>((done) => {
              releaseFixture = done;
            });
          })
          .catch((error: unknown) => {
            rejectEntered(error);
            return error;
          });
        try {
          await entered;
          await expect(isolated.close()).rejects.toThrow(
            'shared migration cluster closed with 1 active fixture(s)',
          );
        } finally {
          releaseFixture?.();
          await fixtureRun;
          await isolated.close().catch(() => {});
        }
        expect(existsSync(root)).toBe(false);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('isolates peer role IN DATABASE settings without false-tripping concurrent healthy cases', async () => {
      const dirFault = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-peer-setting-fault-'));
      const dirClean = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-peer-setting-clean-'));
      try {
        writeFileSync(join(dirClean, '0001_clean.sql'), 'CREATE TABLE item(id integer);');
        writeFileSync(join(dirClean, '0001_clean.down.sql'), 'DROP TABLE item;');

        let resolveDbB!: (db: string) => void;
        let rejectDbB!: (error: unknown) => void;
        const dbBReady = new Promise<string>((resolve, reject) => {
          resolveDbB = resolve;
          rejectDbB = reject;
        });
        let resolveMutated!: () => void;
        const mutated = new Promise<void>((resolve) => {
          resolveMutated = resolve;
        });
        let resolveCleanDone!: () => void;
        const cleanDone = new Promise<void>((resolve) => {
          resolveCleanDone = resolve;
        });

        await Promise.all([
          requireCluster()
            .withFixture(dirClean, async (caseB) => {
              try {
                const empty = await caseB.catalog();
                await caseB.up();
                const dbB = String((caseB.worker.options as PoolConfig).database);
                resolveDbB(dbB);
                await mutated;
                // Case A's role has now added an ALTER ROLE <roleA> IN DATABASE <dbB> SET ... row
                // in pg_db_role_setting; healthy Case B must NOT false-trip.
                const applied = await caseB.catalog();
                expect(applied).not.toEqual(empty);
                await caseB.down();
                expect(await caseB.catalog()).toEqual(empty);
              } finally {
                resolveCleanDone();
              }
            })
            .catch((error: unknown) => {
              rejectDbB(error);
              throw error;
            }),
          (async () => {
            try {
              const dbB = await dbBReady;
              writeFileSync(
                join(dirFault, '0001_cross_db_setting.sql'),
                `ALTER ROLE CURRENT_USER IN DATABASE "${dbB}" SET application_name = 'cross_db_probe';`,
              );
              writeFileSync(join(dirFault, '0001_cross_db_setting.down.sql'), 'SELECT 1;');
              await requireCluster().withFixture(dirFault, async (caseA) => {
                try {
                  await expect(caseA.up()).rejects.toThrow(
                    'disposable migration role state changed',
                  );
                  await expect(caseA.catalog()).rejects.toThrow('isolation preflight');
                } finally {
                  resolveMutated();
                }
                await cleanDone;
              });
            } finally {
              resolveMutated();
            }
          })(),
        ]);
      } finally {
        rmSync(dirFault, { recursive: true, force: true });
        rmSync(dirClean, { recursive: true, force: true });
      }
    });

    it('keeps the template database closed and rejects unexpected foreign sessions on a fixture database', async () => {
      const directory = mkdtempSync(join(tmpdir(), 'ctr-shared-nc-foreign-session-'));
      try {
        // Template database itself stays closed to connections after initial setup.
        const tpl = await requireCluster().admin.query<{ datallowconn: boolean }>(
          "SELECT datallowconn FROM pg_catalog.pg_database WHERE datname LIKE 'ctr_tpl_%'",
        );
        expect(tpl.rows).toEqual([{ datallowconn: false }]);

        writeFileSync(join(directory, '0001_item.sql'), 'CREATE TABLE item(id integer);');
        writeFileSync(join(directory, '0001_item.down.sql'), 'DROP TABLE item;');
        await requireCluster().withFixture(directory, async (fixture) => {
          await fixture.up();
          const dbName = String((fixture.worker.options as PoolConfig).database);
          const opts = fixture.worker.options as PoolConfig;
          const foreignRole = 'ctr_foreign_probe_role';
          const foreignPassword = 'ctr_foreign_probe_password';
          await requireCluster().admin.query(
            `CREATE ROLE "${foreignRole}" LOGIN PASSWORD '${foreignPassword}'`,
          );
          let foreignClient: Client | undefined;
          try {
            await requireCluster().admin.query(
              `GRANT CONNECT ON DATABASE "${dbName}" TO "${foreignRole}"`,
            );
            foreignClient = new Client({
              host: opts.host,
              port: opts.port,
              user: foreignRole,
              password: foreignPassword,
              ssl: false,
              database: dbName,
            });
            await foreignClient.connect();
            await expect(fixture.catalog()).rejects.toThrow(
              'disposable migration database has unexpected foreign session',
            );
          } finally {
            await foreignClient?.end().catch(() => {});
            await requireCluster()
              .admin.query(`REVOKE ALL ON DATABASE "${dbName}" FROM "${foreignRole}"`)
              .catch(() => {});
            await requireCluster()
              .admin.query(`DROP ROLE IF EXISTS "${foreignRole}"`)
              .catch(() => {});
          }
          // Once the foreign session disconnects, fixture operations succeed again.
          await fixture.down();
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('fails closed on invalid or excessive maxConcurrency headroom', async () => {
      await expect(startSharedMigrationCluster({ maxConcurrency: 0 })).rejects.toThrow(
        'maxConcurrency must be a positive integer',
      );
      await expect(startSharedMigrationCluster({ maxConcurrency: 20 })).rejects.toThrow(
        'lacks connection headroom',
      );
    });
  },
);
