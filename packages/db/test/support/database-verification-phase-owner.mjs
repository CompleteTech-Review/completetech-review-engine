import process from 'node:process';

const owner = process.env.CTR_DB_VERIFY_OWNER_PID;
// A descendant can inherit --import via execArgv, but this check applies to the direct phase.
delete process.env.CTR_DB_VERIFY_OWNER_PID;
if (owner !== undefined && owner !== String(process.ppid)) {
  process.stderr.write('Database verification phase lost its launcher.\n');
  process.exit(1);
}
