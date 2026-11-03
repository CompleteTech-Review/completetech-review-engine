import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { runMigrations } from './migrations.js';

const connectionString = process.env['DATABASE_URL'];
if (connectionString === undefined) {
  console.error('DATABASE_URL is required to run migrations');
  process.exit(1);
}

const directory = fileURLToPath(new URL('../migrations', import.meta.url));
const pool = new Pool({ connectionString, max: 1 });

try {
  const result = await runMigrations(pool, { directory });
  console.info(
    `migrations applied: ${result.applied.length === 0 ? 'none' : result.applied.join(', ')}`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
