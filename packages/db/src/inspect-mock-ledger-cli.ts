import { Pool } from 'pg';
import { assertLocalFixtureDatabase } from './fixtures/load-args.js';
import { inspectMockLedger, parseRunId } from './inspect-mock-ledger.js';

try {
  const run = parseRunId(process.argv.slice(2));
  const connectionString = process.env['DATABASE_URL'] ?? '';
  assertLocalFixtureDatabase(connectionString, process.env);
  const pool = new Pool({ connectionString, max: 1 });
  try {
    const client = await pool.connect();
    try {
      console.info(JSON.stringify(await inspectMockLedger(client, run), null, 2));
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
} catch {
  // Do not leak connection details, database errors, or supplied arguments.
  console.error('Ledger inspection failed. Check the run UUID and local database configuration.');
  process.exitCode = 1;
}
