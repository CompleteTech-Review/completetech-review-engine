import { Pool } from 'pg';
import { loadBillingFixtures } from './fixtures/billing-loader.js';
import { assertLocalFixtureDatabase, parseLoadArguments } from './fixtures/load-args.js';

// Development (`pnpm seed`) and CI call this same entry point. Diagnostics are limited to
// the option names and fixed messages, so the connection string is never printed.
const connectionString = process.env['DATABASE_URL'] ?? '';
let args: ReturnType<typeof parseLoadArguments>;
try {
  args = parseLoadArguments(process.argv.slice(2));
  assertLocalFixtureDatabase(connectionString, process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const pool = new Pool({ connectionString, max: 1 });
try {
  const result = await loadBillingFixtures(pool, args);
  console.info(
    `billing fixtures ${result.rowsInserted === 0 ? 'already present' : 'loaded'} in schema ${result.schema} (${result.target} target): ${result.rowsInserted} row(s) inserted, ${result.rowsVerified} owned row(s) verified across ${result.scenarios} scenario(s)`,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await pool.end();
}
