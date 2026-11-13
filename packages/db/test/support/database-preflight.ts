import { Pool } from 'pg';

/** Read-only: fixtures must never install a shared extension into their own schema. */
export async function requirePublicTestExtension(pool: Pool): Promise<void> {
  const result = await pool.query<{ namespace: string }>(`
    SELECT n.nspname AS namespace
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname = 'btree_gist'
  `);
  if (result.rows[0]?.namespace !== 'public') {
    throw new Error(
      'Database tests require btree_gist in public before parallel fixtures start. ' +
        'Provision it in an owned disposable database as documented in packages/db/README.md; ' +
        'the test preflight does not install or relocate extensions.',
    );
  }
}

export default async function setup(): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) return;
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
  });
  try {
    await requirePublicTestExtension(pool);
  } finally {
    await pool.end();
  }
}
