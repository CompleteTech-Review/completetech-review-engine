import {
  parseVerificationArguments,
  runDatabaseVerification,
} from './support/database-verification.js';

const cancellation = new AbortController();
let signalCode = 0;
process.once('SIGINT', () => {
  signalCode = 130;
  cancellation.abort();
});
process.once('SIGTERM', () => {
  signalCode = 143;
  cancellation.abort();
});
try {
  const options = parseVerificationArguments(process.argv.slice(2), process.cwd());
  const evidence = await runDatabaseVerification({ ...options, signal: cancellation.signal });
  process.stdout.write(`Owned database verification passed. Bounded evidence: ${evidence}\n`);
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : 'Owned database verification failed'}\n`,
  );
  process.exitCode = signalCode || 1;
}
