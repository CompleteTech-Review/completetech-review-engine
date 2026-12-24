#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openTenantDatabase } from '@ctr/db';
import {
  EvaluationRuntimeError,
  runEvaluation,
  type EvaluationReport,
  type EvaluationRunRequest,
} from './runtime.js';

const HELP =
  'Usage: ctr-evaluate --root DIRECTORY --manifest RELATIVE_PATH --run-id UUID [--baseline-run-id UUID]\n' +
  '       ctr-evaluate --feedback-replay\n' +
  'Database evaluation requires trusted CTR_EVALUATION_DATABASE_URL and CTR_EVALUATION_TENANT_ID and supports synthetic mock-default-v1 only.\n' +
  'Feedback replay runs offline with synthetic records and needs no database configuration.\n';
const FEEDBACK_REPLAY = '--feedback-replay';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function evaluationCommand(
  argv: readonly string[],
  environment: NodeJS.ProcessEnv,
): {
  readonly request: EvaluationRunRequest;
  readonly connectionString: string;
  readonly schema: string;
} {
  if (argv.length < 6 || argv.length > 8 || argv.length % 2 !== 0)
    throw new EvaluationRuntimeError('invalid_input');
  const values = new Map<string, string>();
  const allowed = new Set(['--root', '--manifest', '--run-id', '--baseline-run-id']);
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (
      !key ||
      !allowed.has(key) ||
      values.has(key) ||
      !value ||
      value.length > 4096 ||
      Array.from(value).some((character) => {
        const code = character.codePointAt(0) ?? 0;
        return code < 32 || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff);
      })
    )
      throw new EvaluationRuntimeError('invalid_input');
    values.set(key, value);
  }
  const root = values.get('--root');
  const manifestPath = values.get('--manifest');
  const runId = values.get('--run-id');
  const baselineRunId = values.get('--baseline-run-id');
  const tenantId = environment['CTR_EVALUATION_TENANT_ID'];
  const connectionString = environment['CTR_EVALUATION_DATABASE_URL'];
  const schema = environment['CTR_EVALUATION_DATABASE_SCHEMA'] ?? 'public';
  const perCase = environment['CTR_EVALUATION_PER_CASE_TIMEOUT_MS'] ?? '10000';
  const total = environment['CTR_EVALUATION_TOTAL_TIMEOUT_MS'] ?? '60000';
  if (
    !root ||
    !manifestPath ||
    !runId ||
    !UUID.test(runId) ||
    !tenantId ||
    !UUID.test(tenantId) ||
    !connectionString ||
    !/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
    !/^[1-9][0-9]*$/.test(perCase) ||
    !/^[1-9][0-9]*$/.test(total) ||
    (baselineRunId !== undefined && (!UUID.test(baselineRunId) || baselineRunId === runId))
  )
    throw new EvaluationRuntimeError('invalid_input');
  const perCaseTimeoutMs = Number(perCase);
  const totalTimeoutMs = Number(total);
  if (
    !Number.isSafeInteger(perCaseTimeoutMs) ||
    perCaseTimeoutMs > 10000 ||
    !Number.isSafeInteger(totalTimeoutMs) ||
    totalTimeoutMs > 60000
  )
    throw new EvaluationRuntimeError('invalid_input');
  try {
    const url = new URL(connectionString);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw 0;
  } catch {
    throw new EvaluationRuntimeError('invalid_input');
  }
  return Object.freeze({
    connectionString,
    schema,
    request: Object.freeze({
      tenantId,
      runId,
      root,
      manifestPath,
      perCaseTimeoutMs,
      totalTimeoutMs,
      ...(baselineRunId ? { baselineRunId } : {}),
    }),
  });
}

/** Redacted single-run CLI output; reporting is produced by the bound runtime. */
export function evaluationOutput(report: EvaluationReport) {
  return {
    runId: report.receipt.runId,
    status: report.receipt.outcome.status,
    replayed: report.receipt.replayed,
    evidenceDigest: report.receipt.evidenceDigest,
    metrics: report.receipt.outcome.metrics,
    baseline: report.baseline,
    inference: 'synthetic_heuristic',
    monetaryCost: 'not_measured',
    presetReport: report.presetReport,
  };
}

async function main(): Promise<void> {
  if (process.argv.length === 3 && process.argv[2] === '--help') {
    process.stdout.write(HELP);
    return;
  }
  const abort = new AbortController();
  let signalCode: number | undefined;
  const interrupted = (): void => {
    signalCode ??= 130;
    abort.abort();
  };
  const terminated = (): void => {
    signalCode ??= 143;
    abort.abort();
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', terminated);
  let database: ReturnType<typeof openTenantDatabase> | undefined;
  try {
    const argv = process.argv.slice(2);
    if (argv.length === 1 && argv[0] === FEEDBACK_REPLAY) {
      const { runSyntheticFeedbackReplay } = await import('./synthetic-feedback-replay.js');
      const report = runSyntheticFeedbackReplay();
      process.stdout.write(`${JSON.stringify(report)}\n`);
      return;
    }
    const command = evaluationCommand(argv, process.env);
    database = openTenantDatabase({
      connectionString: command.connectionString,
      schema: command.schema,
      maxConnections: 2,
    });
    const report = await runEvaluation(command.request, database, abort.signal);
    // No corpus paths, labels, expected text, model bodies or credentials enter stdout.
    process.stdout.write(`${JSON.stringify(evaluationOutput(report))}\n`);
    if (
      report.receipt.outcome.status !== 'completed' ||
      !['not_requested', 'passed'].includes(report.baseline.status)
    )
      process.exitCode = 1;
  } catch (error) {
    const reason = error instanceof EvaluationRuntimeError ? error.reason : 'unavailable';
    process.stderr.write(`Evaluation ${reason}\n`);
    process.exitCode = signalCode ?? 1;
  } finally {
    if (database) {
      try {
        await database.close();
      } catch {
        process.stderr.write('Evaluation cleanup unavailable\n');
        process.exitCode = signalCode ?? 1;
      }
    }
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', terminated);
    if (signalCode !== undefined) process.exitCode = signalCode;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
