import { evaluationDocumentDigest, type EvaluationConfiguration } from '@ctr/db';
import { groupedReceiptReport, type GroupedReceiptInput } from './grouped-receipt-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

export interface ExpectedSuiteRun {
  readonly corpusDigest: string;
  readonly configuration: RecordedConfiguration;
}

export interface OwnerFailureNotification {
  readonly runIdentity: string;
  readonly runKind: 'nightly' | 'pre-release';
  readonly report: FullSuiteResults;
}

export interface OwnerNotifier {
  notifyFailure(notification: OwnerFailureNotification): Promise<void>;
}

type GroupedMetrics = ReturnType<typeof groupedReceiptReport>['groups'][number];

export interface FullSuiteMetricGroup {
  readonly corpusDigest: string;
  readonly configurationDigests: string[];
  readonly completedRuns: number;
  readonly completedCases: number;
  readonly metrics: GroupedMetrics['metrics'];
  readonly timeToFirstReview: null;
  readonly timeToFirstReviewStatus: 'not_measured';
  readonly costPerPr: null;
  readonly costPerPrStatus: 'not_measured';
}

export interface FullSuiteResults {
  readonly version: 1;
  readonly runKind: 'nightly' | 'pre-release';
  readonly runIdentity: string;
  readonly status: 'complete' | 'partial';
  readonly expectedRuns: number;
  readonly completedRuns: number;
  readonly missing: Array<{ corpusDigest: string; configurationDigest: string }>;
  readonly duplicate: Array<{
    corpusDigest: string;
    configurationDigest: string;
    runIds: string[];
  }>;
  readonly unexpected: Array<{ runId: string; corpusDigest: string; configurationDigest: string }>;
  readonly unfinished: Array<{ runId: string; status: string }>;
  readonly groups: FullSuiteMetricGroup[];
}

export interface FullSuiteDelivery {
  readonly report: FullSuiteResults;
  readonly notification: 'not-needed' | 'sent' | 'failed';
}

const DIGEST = /^[0-9a-f]{64}$/;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Builds an offline, bounded full-suite summary and separately records notification delivery. */
export async function fullSuiteResults(input: {
  readonly runKind: 'nightly' | 'pre-release';
  readonly expected: readonly ExpectedSuiteRun[];
  readonly receipts: readonly GroupedReceiptInput[];
  readonly notifier: OwnerNotifier;
}): Promise<FullSuiteDelivery> {
  if (
    !input ||
    !['nightly', 'pre-release'].includes(input.runKind) ||
    !Array.isArray(input.expected) ||
    input.expected.length > 1000 ||
    !Array.isArray(input.receipts) ||
    input.receipts.length > 10000 ||
    !input.notifier ||
    typeof input.notifier.notifyFailure !== 'function'
  )
    throw new Error('Invalid full-suite input');

  const expected = new Map<string, ExpectedSuiteRun>();
  for (const slot of input.expected) {
    evaluationDocumentDigest(slot);
    const configuration = slot.configuration;
    const reference = /^[A-Za-z0-9][A-Za-z0-9_./-]{0,127}$/;
    if (
      !DIGEST.test(slot.corpusDigest) ||
      configuration.mode !== 'recorded-reference-v1' ||
      !(
        ['agent', 'agentVersion', 'preset', 'presetVersion', 'model', 'modelVersion'] as const
      ).every(
        (key) => typeof configuration[key] === 'string' && reference.test(configuration[key]),
      ) ||
      !Number.isSafeInteger(configuration.perCaseTimeoutMs) ||
      configuration.perCaseTimeoutMs < 1 ||
      configuration.perCaseTimeoutMs > 10000 ||
      !Number.isSafeInteger(configuration.totalTimeoutMs) ||
      configuration.totalTimeoutMs < 1 ||
      configuration.totalTimeoutMs > 60000 ||
      Object.keys(configuration).sort().join(',') !==
        [
          'mode',
          'agent',
          'agentVersion',
          'preset',
          'presetVersion',
          'model',
          'modelVersion',
          'perCaseTimeoutMs',
          'totalTimeoutMs',
        ]
          .sort()
          .join(',')
    )
      throw new Error('Invalid expected suite configuration');
    const configurationDigest = evaluationDocumentDigest(configuration);
    const key = JSON.stringify([slot.corpusDigest, configurationDigest]);
    if (expected.has(key)) throw new Error('Duplicate expected suite run');
    expected.set(key, slot);
  }

  // Validate every trusted receipt, including unexpected ones, before using any for metrics.
  groupedReceiptReport(input.receipts);
  const matching = new Map<string, Map<string, GroupedReceiptInput>>();
  const unexpected: FullSuiteResults['unexpected'] = [];
  const unexpectedRunIds = new Set<string>();
  for (const item of input.receipts) {
    const key = JSON.stringify([item.receipt.corpusDigest, item.receipt.configurationDigest]);
    if (!expected.has(key)) {
      if (unexpectedRunIds.has(item.receipt.runId)) continue;
      unexpectedRunIds.add(item.receipt.runId);
      unexpected.push({
        runId: item.receipt.runId,
        corpusDigest: item.receipt.corpusDigest,
        configurationDigest: item.receipt.configurationDigest,
      });
      continue;
    }
    let runs = matching.get(key);
    if (!runs) matching.set(key, (runs = new Map()));
    runs.set(item.receipt.runId, item);
  }

  const missing: FullSuiteResults['missing'] = [];
  const duplicate: FullSuiteResults['duplicate'] = [];
  const matched: GroupedReceiptInput[] = [];
  const unfinished: FullSuiteResults['unfinished'] = [];
  for (const [key, slot] of expected) {
    const runs = [...(matching.get(key)?.values() ?? [])].sort((a, b) =>
      compare(a.receipt.runId, b.receipt.runId),
    );
    if (!runs.length) {
      missing.push({
        corpusDigest: slot.corpusDigest,
        configurationDigest: evaluationDocumentDigest(slot.configuration),
      });
      continue;
    }
    if (runs.length > 1)
      duplicate.push({
        corpusDigest: slot.corpusDigest,
        configurationDigest: evaluationDocumentDigest(slot.configuration),
        runIds: runs.map(({ receipt }) => receipt.runId),
      });
    if (runs.length === 1) {
      const run = runs[0]!;
      if (run.receipt.outcome.status === 'completed') matched.push(run);
      else unfinished.push({ runId: run.receipt.runId, status: run.receipt.outcome.status });
    } else {
      for (const run of runs) {
        if (run.receipt.outcome.status !== 'completed')
          unfinished.push({ runId: run.receipt.runId, status: run.receipt.outcome.status });
      }
    }
  }
  const reportForMetrics = groupedReceiptReport(matched);
  const complete =
    input.expected.length > 0 &&
    missing.length === 0 &&
    duplicate.length === 0 &&
    unexpected.length === 0 &&
    unfinished.length === 0 &&
    matched.length === input.expected.length;
  const runIdentity = evaluationDocumentDigest({
    version: 1,
    runKind: input.runKind,
    expected: [...expected.keys()].sort(),
  });
  const report: FullSuiteResults = {
    version: 1,
    runKind: input.runKind,
    runIdentity,
    status: complete ? 'complete' : 'partial',
    expectedRuns: input.expected.length,
    completedRuns: matched.length,
    missing: missing.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
    duplicate: duplicate.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b))),
    unexpected: unexpected.sort((a, b) => compare(a.runId, b.runId)),
    unfinished: unfinished.sort((a, b) => compare(a.runId, b.runId)),
    groups: reportForMetrics.groups.map((group) => ({
      corpusDigest: group.corpusDigest,
      configurationDigests: group.configurationDigests,
      completedRuns: group.completedRuns,
      completedCases: group.completedCases,
      metrics: group.metrics,
      timeToFirstReview: group.timeToFirstReview,
      timeToFirstReviewStatus: group.timeToFirstReviewStatus,
      costPerPr: group.costPerPr,
      costPerPrStatus: group.costPerPrStatus,
    })),
  };
  if (complete) return { report, notification: 'not-needed' };
  try {
    await input.notifier.notifyFailure({
      runIdentity,
      runKind: input.runKind,
      report: structuredClone(report),
    });
    return { report, notification: 'sent' };
  } catch {
    return { report, notification: 'failed' };
  }
}
