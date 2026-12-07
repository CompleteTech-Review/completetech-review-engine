import { readFile, rm } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join, relative } from 'node:path';
import {
  parseVerificationArguments,
  runDatabaseVerification,
  VerificationFailure,
} from './support/database-verification.js';

interface TimingResultJson {
  phases?: { name: string; passed: boolean; durationMs?: number }[];
  timings?: {
    capacityCheckMs?: number;
    clusterStartMs?: number;
    clusterCloseMs?: number;
    disposalWaitMs?: number;
    totalMs?: number;
  };
}

interface VitestJsonReport {
  numTotalTestSuites?: number;
  numPassedTestSuites?: number;
  numTotalTests?: number;
  numPassedTests?: number;
  numPendingTests?: number;
  numTodoTests?: number;
  startTime?: number;
  testResults?: {
    name: string;
    status: string;
    startTime: number;
    endTime: number;
    assertionResults?: { status: string }[];
  }[];
}

async function emitProfileSummary(archive: string, cwd: string): Promise<void> {
  const resultRaw = await readFile(join(archive, 'result.json'), 'utf8');
  const result = JSON.parse(resultRaw) as TimingResultJson;
  const memGiB = (totalmem() / 1024 ** 3).toFixed(1);
  process.stdout.write(
    `[spike-1294-profile] host cpus=${cpus().length} memGiB=${memGiB} timings=${JSON.stringify(result.timings ?? {})}\n`,
  );
  for (const phase of result.phases ?? []) {
    process.stdout.write(
      `[spike-1294-phase] name=${phase.name} passed=${String(phase.passed)} durationMs=${String(phase.durationMs ?? -1)}\n`,
    );
  }
  const vitestReportPath = join(archive, 'tests-vitest.json');
  try {
    const reportRaw = await readFile(vitestReportPath, 'utf8');
    const report = JSON.parse(reportRaw) as VitestJsonReport;
    const files = (report.testResults ?? [])
      .map((entry) => {
        const assertions = entry.assertionResults ?? [];
        const passed = assertions.filter((a) => a.status === 'passed').length;
        const skipped = assertions.filter(
          (a) => a.status === 'pending' || a.status === 'skipped',
        ).length;
        const durationMs = Math.max(0, Math.round(entry.endTime - entry.startTime));
        return {
          file: relative(cwd, entry.name),
          status: entry.status,
          durationMs,
          total: assertions.length,
          passed,
          skipped,
          startOffsetMs: report.startTime ? Math.round(entry.startTime - report.startTime) : 0,
          endOffsetMs: report.startTime ? Math.round(entry.endTime - report.startTime) : 0,
        };
      })
      .sort((a, b) => b.durationMs - a.durationMs);
    const sumFileMs = files.reduce((acc, item) => acc + item.durationMs, 0);
    process.stdout.write(
      `[spike-1294-tests-summary] files=${files.length} totalTests=${String(report.numTotalTests ?? 0)} passedTests=${String(report.numPassedTests ?? 0)} skippedTests=${String(report.numPendingTests ?? 0)} sumFileDurationMs=${sumFileMs}\n`,
    );
    for (const [rank, item] of files.entries()) {
      process.stdout.write(
        `[spike-1294-file] rank=${rank + 1} durationMs=${item.durationMs} startOffsetMs=${item.startOffsetMs} endOffsetMs=${item.endOffsetMs} passed=${item.passed} skipped=${item.skipped} total=${item.total} file=${item.file}\n`,
      );
    }
    await rm(vitestReportPath, { force: true });
  } catch {
    // Non-fatal if vitest JSON report was not produced.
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
  await emitProfileSummary(archive, options.cwd);
  process.stdout.write(`Owned database verification passed. Bounded evidence: ${archive}\n`);
} catch (error) {
  process.stderr.write(
    `${error instanceof VerificationFailure ? error.message : `database verification failed (launcher-error): ${error instanceof Error ? error.message : 'unknown'}`}\n`,
  );
  process.exitCode =
    error instanceof VerificationFailure && error.category === 'cancelled' ? signalCode || 1 : 1;
}
