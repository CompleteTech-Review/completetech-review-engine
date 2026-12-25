import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseTimingLine } from './support/owned-timing-reporter.js';
import {
  parseVerificationArguments,
  runDatabaseVerification,
  VerificationFailure,
} from './support/database-verification.js';

interface VerificationSummary {
  shard?: { index: number; count: number };
  phases?: { name: string; durationMs?: number }[];
  timings?: {
    clusterStartMs?: number;
    clusterCloseMs?: number;
    disposalWaitMs?: number;
    totalMs?: number;
  };
}

function seconds(ms: number | undefined): string {
  return ms === undefined ? 'n/a' : `${(ms / 1000).toFixed(2)}s`;
}

async function formatTimingSummary(archive: string): Promise<string> {
  try {
    const parsed = JSON.parse(
      await readFile(join(archive, 'result.json'), 'utf8'),
    ) as VerificationSummary;
    const parts: string[] = [];
    if (parsed.shard) parts.push(`shard=${parsed.shard.index}/${parsed.shard.count}`);
    if (parsed.timings?.totalMs !== undefined)
      parts.push(`total=${seconds(parsed.timings.totalMs)}`);
    if (parsed.timings?.clusterStartMs !== undefined)
      parts.push(`clusterStart=${seconds(parsed.timings.clusterStartMs)}`);
    for (const phase of parsed.phases ?? []) {
      if (phase.durationMs !== undefined) parts.push(`${phase.name}=${seconds(phase.durationMs)}`);
    }
    if (parsed.timings?.clusterCloseMs !== undefined)
      parts.push(`clusterClose=${seconds(parsed.timings.clusterCloseMs)}`);
    return parts.length > 0 ? ` (${parts.join(' ')})` : '';
  } catch {
    return '';
  }
}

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
  // Read only this run's bounded, redacted phase log after successful disposal.
  if (options.shard) {
    const timing = await readFile(join(archive, 'tests.log'), 'utf8')
      .then(parseTimingLine)
      .catch(() => undefined);
    if (timing) process.stdout.write(timing + '\n');
  }
  const summary = await formatTimingSummary(archive);
  process.stdout.write(
    `Owned database verification passed${summary}. Bounded evidence: ${archive}\n`,
  );
} catch (error) {
  process.stderr.write(
    `${error instanceof VerificationFailure ? error.message : `database verification failed (launcher-error): ${error instanceof Error ? error.message : 'unknown'}`}\n`,
  );
  process.exitCode =
    error instanceof VerificationFailure && error.category === 'cancelled' ? signalCode || 1 : 1;
}
