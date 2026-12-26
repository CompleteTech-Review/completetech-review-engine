import { Client } from 'pg';
import { assertLocalFixtureDatabase } from './fixtures/load-args.js';
import { inspectMockLedger, parseRunId } from './inspect-mock-ledger.js';

try {
  const run = parseRunId(process.argv.slice(2));
  const connectionString = process.env['DATABASE_URL'] ?? '';
  assertLocalFixtureDatabase(connectionString, process.env);
  const client = new Client({ connectionString });
  let connectionFailed = false;
  client.on('error', () => {
    connectionFailed = true;
  });
  let rows: unknown[];
  try {
    await client.connect();
    rows = await inspectMockLedger(client, run);
  } finally {
    await client.end();
  }
  if (connectionFailed) throw new Error('Database connection failed');
  console.info(JSON.stringify(rows, null, 2));
} catch {
  // Do not leak connection details, database errors, or supplied arguments.
  console.error('Ledger inspection failed. Check the run UUID and local database configuration.');
  process.exitCode = 1;
}
