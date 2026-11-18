import {
  parseVerificationArguments,
  runDatabaseVerification,
  VerificationFailure,
} from './support/database-verification.js';

const cancellation = new AbortController();
let signalCode = 0;
for (const [signal, code] of [
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
] as const)
  process.on(signal, () => {
    if (cancellation.signal.aborted) return;
    signalCode = code;
    process.stderr.write(`Received ${signal}; cancellation requested.\n`);
    cancellation.abort();
  });
try {
  const options = parseVerificationArguments(process.argv.slice(2), process.cwd());
  const archive = await runDatabaseVerification({ ...options, signal: cancellation.signal });
  process.stdout.write(`Owned database verification passed. Bounded evidence: ${archive}\n`);
} catch (error) {
  process.stderr.write(
    `${error instanceof VerificationFailure ? error.message : `database verification failed (launcher-error): ${error instanceof Error ? error.message : 'unknown'}`}\n`,
  );
  process.exitCode =
    error instanceof VerificationFailure && error.category === 'cancelled' ? signalCode || 1 : 1;
}
