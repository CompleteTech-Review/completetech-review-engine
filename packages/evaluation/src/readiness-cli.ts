#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateReadinessCorpus } from './readiness-runtime.js';

/** Explicit file entry point; no database, provider credentials, activation or writes. */
export async function readinessMain(
  argv: readonly string[],
  output: (text: string) => void,
): Promise<number> {
  try {
    if (argv.length !== 1 || !argv[0] || argv[0].length > 4096) throw new Error();
    const report = await evaluateReadinessCorpus(argv[0]);
    output(`${JSON.stringify(report, null, 2)}\n`);
    return report.policyFloor.status === 'passed' ? 0 : 1;
  } catch {
    output(
      `${JSON.stringify({ profile: 'readiness-policy-v1', status: 'failed', error: 'invalid_input_or_execution_failure' })}\n`,
    );
    return 1;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await readinessMain(process.argv.slice(2), (text) =>
    process.stdout.write(text),
  );
}
