import { readFileSync } from 'node:fs';
import {
  parseObservabilityConfiguration,
  startRuntimeTelemetry,
  type RuntimeTelemetry,
} from '@ctr/observability';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runMockReview } from './pipeline.js';
import { FingerprintAnchorError } from './fingerprint-anchor.js';
import {
  ReviewBodyTooLargeError,
  composeConsolidatedReview,
  storeDryRunPayload,
} from './publisher.js';
import type { ReviewInput } from './types.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const defaultFixturePath = join(repoRoot, 'fixtures/mock-pr.json');
const defaultArtifactDirectory = join(repoRoot, '.artifacts/mock-review');

export interface CliSummary {
  readonly runId: string;
  readonly headSha: string;
  readonly execution: string;
  /** Legacy merge-blocking label; kept for existing consumers. */
  readonly decision: 'blocking' | 'non-blocking';
  /** Explicit merge-blocking flag; `outcome` may be `incomplete` while this is true. */
  readonly mergeBlocking: boolean;
  readonly outcome: 'blocking' | 'non_blocking' | 'incomplete';
  readonly workflowState: string;
  readonly completion: string;
  readonly findings: number;
  readonly dryRun: true;
  readonly writes: number;
  readonly artifact: string;
}

/**
 * Exercise the same consolidated composer the live publisher will use, then persist
 * the dry-run payload under its review key. Extracted from the entrypoint so a test
 * can drive the CLI end to end without spawning a subprocess.
 */
export async function runCli(
  fixturePath: string = defaultFixturePath,
  artifactDirectory: string = defaultArtifactDirectory,
): Promise<CliSummary> {
  const input = JSON.parse(readFileSync(fixturePath, 'utf8')) as ReviewInput;

  const result = await runMockReview(input);
  const payload = composeConsolidatedReview(result);
  const artifact = storeDryRunPayload(payload, artifactDirectory);

  return {
    runId: result.runId,
    headSha: result.headSha,
    execution: result.execution.status,
    decision: result.decision.blocking ? 'blocking' : 'non-blocking',
    mergeBlocking: payload.summary.blocking,
    outcome: result.decision.outcome,
    workflowState: payload.summary.workflowState,
    completion: payload.summary.completion,
    findings: result.findings.length,
    dryRun: payload.dryRun,
    writes: payload.writes.length,
    artifact,
  };
}

/**
 * Report an expected, operator-facing CLI failure without an unhandled rejection.
 * Returns `true` when the error was handled and `false` for unexpected failures the
 * caller should rethrow.
 */
export function reportCliError(error: unknown): boolean {
  if (error instanceof ReviewBodyTooLargeError || error instanceof FingerprintAnchorError) {
    process.stderr.write(`ctr review: ${error.message}\n`);
    process.exitCode = 1;
    return true;
  }
  return false;
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const fixturePath = resolve(process.argv[2] ?? defaultFixturePath);
  let telemetry: RuntimeTelemetry | undefined;
  try {
    telemetry = await startRuntimeTelemetry(parseObservabilityConfiguration('worker'));
    const summary = await runCli(fixturePath, defaultArtifactDirectory);
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } catch (error) {
    if (!reportCliError(error)) {
      throw error;
    }
  } finally {
    if ((await telemetry?.shutdown()) === false)
      process.stderr.write('Review telemetry export failed\n');
  }
}
