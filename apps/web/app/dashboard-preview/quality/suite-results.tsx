import styles from './quality.module.css';

export type SuiteRunKind = 'nightly' | 'pre-release';
export type SuiteOutcomeStatus = 'complete' | 'partial';
export type SuiteNotificationStatus = 'not-needed' | 'sent' | 'failed';
export type SuiteUnfinishedStatus = 'failed' | 'cancelled' | 'timed_out' | 'incomplete';

export interface SuiteMetricDisplay {
  readonly precision: number | null;
  readonly recall: number | null;
  readonly blockingPrecision: number | null;
  readonly falseBlockRate: number | null;
  readonly inlineCommentsPerPr: number | null;
}

export interface SuiteGroupDisplay {
  readonly corpusDigest: string;
  readonly configurationDigests: readonly string[];
  readonly completedRuns: number;
  readonly completedCases: number;
  readonly metrics: SuiteMetricDisplay | null;
  readonly timeToFirstReviewStatus: 'not_measured';
  readonly costPerPrStatus: 'not_measured';
}

export interface SuiteSummaryView {
  readonly runKind: SuiteRunKind;
  readonly runIdentity: string;
  readonly status: SuiteOutcomeStatus;
  readonly expectedRuns: number;
  readonly completedRuns: number;
  readonly missingCount: number;
  readonly duplicateCount: number;
  readonly unexpectedCount: number;
  readonly failedRunCount: number;
  readonly otherUnfinishedStatuses: readonly Exclude<SuiteUnfinishedStatus, 'failed'>[];
  readonly notification: SuiteNotificationStatus;
  readonly groups: readonly SuiteGroupDisplay[];
}

export type ParseSuiteSummaryResult =
  | { readonly ok: true; readonly value: SuiteSummaryView }
  | { readonly ok: false; readonly reason: string };

const MAX_EXPECTED_RUNS = 1000;
const MAX_RECEIPT_INPUTS = 10000;
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UNFINISHED_STATUSES: readonly SuiteUnfinishedStatus[] = [
  'failed',
  'cancelled',
  'timed_out',
  'incomplete',
];
const NOTIFICATION_STATUSES: readonly SuiteNotificationStatus[] = ['not-needed', 'sent', 'failed'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeToken(value: unknown): value is string {
  return typeof value === 'string' && SAFE_TOKEN.test(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseConfigurationDigests(
  raw: unknown,
): { ok: true; value: string[] } | { ok: false; reason: string } {
  if (raw === undefined) {
    return { ok: true, value: [] };
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EXPECTED_RUNS) {
    return {
      ok: false,
      reason: 'Configuration digests must be a non-empty bounded array when provided.',
    };
  }
  const seen = new Set<string>();
  const digests: string[] = [];
  for (const item of raw) {
    if (!isSafeToken(item)) {
      return { ok: false, reason: 'Malformed configuration digest entry.' };
    }
    if (seen.has(item)) {
      return { ok: false, reason: 'Duplicate configuration digest in metric group.' };
    }
    seen.add(item);
    digests.push(item);
  }
  digests.sort(compareStrings);
  return { ok: true, value: digests };
}

function suiteGroupIdentity(
  group: Pick<SuiteGroupDisplay, 'corpusDigest' | 'configurationDigests'>,
): string {
  return JSON.stringify([group.corpusDigest, group.configurationDigests]);
}

function isSafeCount(value: unknown, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function parseOptionalRate(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) {
    return { ok: true, value };
  }
  return { ok: false };
}

function parseOptionalNonNegativeNumber(
  value: unknown,
): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return { ok: true, value };
  }
  return { ok: false };
}

function parseMetrics(
  raw: unknown,
): { ok: true; value: SuiteMetricDisplay | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  if (!isPlainObject(raw)) return { ok: false };

  const precision = parseOptionalRate(raw.precision);
  const recall = parseOptionalRate(raw.recall);
  const blockingPrecision = parseOptionalRate(raw.blockingPrecision);
  const falseBlockRate = parseOptionalRate(raw.falseBlockRate);
  const inlineCommentsPerPr = parseOptionalNonNegativeNumber(raw.inlineCommentsPerPr);

  if (
    !precision.ok ||
    !recall.ok ||
    !blockingPrecision.ok ||
    !falseBlockRate.ok ||
    !inlineCommentsPerPr.ok
  ) {
    return { ok: false };
  }

  return {
    ok: true,
    value: {
      precision: precision.value,
      recall: recall.value,
      blockingPrecision: blockingPrecision.value,
      falseBlockRate: falseBlockRate.value,
      inlineCommentsPerPr: inlineCommentsPerPr.value,
    },
  };
}

/**
 * Validates the limited display fields of a full-suite delivery summary at the web boundary.
 * Extra receipt, configuration, or provider fields are ignored and never returned.
 */
export function parseSuiteSummary(input: unknown): ParseSuiteSummaryResult {
  if (!isPlainObject(input)) {
    return { ok: false, reason: 'Expected a suite summary delivery object.' };
  }

  const notification = input.notification;
  if (
    typeof notification !== 'string' ||
    !NOTIFICATION_STATUSES.includes(notification as SuiteNotificationStatus)
  ) {
    return { ok: false, reason: 'Invalid notification status.' };
  }

  const report = input.report;
  if (!isPlainObject(report)) {
    return { ok: false, reason: 'Missing suite report object.' };
  }

  if (report.version !== 1) {
    return { ok: false, reason: 'Unsupported suite report version.' };
  }

  const runKind = report.runKind;
  if (runKind !== 'nightly' && runKind !== 'pre-release') {
    return { ok: false, reason: 'Invalid suite run kind.' };
  }

  if (!isSafeToken(report.runIdentity)) {
    return { ok: false, reason: 'Invalid suite run identity.' };
  }

  const status = report.status;
  if (status !== 'complete' && status !== 'partial') {
    return { ok: false, reason: 'Invalid suite outcome status.' };
  }

  if (
    !isSafeCount(report.expectedRuns, MAX_EXPECTED_RUNS) ||
    !isSafeCount(report.completedRuns, MAX_EXPECTED_RUNS) ||
    report.completedRuns > report.expectedRuns
  ) {
    return { ok: false, reason: 'Invalid expected or completed run counts.' };
  }

  if (
    !Array.isArray(report.missing) ||
    report.missing.length > MAX_EXPECTED_RUNS ||
    !Array.isArray(report.duplicate) ||
    report.duplicate.length > MAX_EXPECTED_RUNS ||
    !Array.isArray(report.unexpected) ||
    report.unexpected.length > MAX_RECEIPT_INPUTS ||
    !Array.isArray(report.unfinished) ||
    report.unfinished.length > MAX_RECEIPT_INPUTS ||
    !Array.isArray(report.groups) ||
    report.groups.length > MAX_EXPECTED_RUNS
  ) {
    return { ok: false, reason: 'Suite summary collections must be bounded arrays.' };
  }

  for (const item of report.missing) {
    if (
      !isPlainObject(item) ||
      !isSafeToken(item.corpusDigest) ||
      !isSafeToken(item.configurationDigest)
    ) {
      return { ok: false, reason: 'Malformed missing slot entry.' };
    }
  }

  for (const item of report.duplicate) {
    if (
      !isPlainObject(item) ||
      !isSafeToken(item.corpusDigest) ||
      !isSafeToken(item.configurationDigest) ||
      !Array.isArray(item.runIds) ||
      item.runIds.length > MAX_RECEIPT_INPUTS ||
      !item.runIds.every(isSafeToken)
    ) {
      return { ok: false, reason: 'Malformed duplicate slot entry.' };
    }
  }

  for (const item of report.unexpected) {
    if (
      !isPlainObject(item) ||
      !isSafeToken(item.runId) ||
      !isSafeToken(item.corpusDigest) ||
      !isSafeToken(item.configurationDigest)
    ) {
      return { ok: false, reason: 'Malformed unexpected run entry.' };
    }
  }

  let failedRunCount = 0;
  const otherUnfinishedStatuses: Exclude<SuiteUnfinishedStatus, 'failed'>[] = [];
  for (const item of report.unfinished) {
    if (
      !isPlainObject(item) ||
      !isSafeToken(item.runId) ||
      typeof item.status !== 'string' ||
      !UNFINISHED_STATUSES.includes(item.status as SuiteUnfinishedStatus)
    ) {
      return { ok: false, reason: 'Malformed unfinished run entry.' };
    }
    if (item.status === 'failed') {
      failedRunCount += 1;
    } else {
      otherUnfinishedStatuses.push(item.status as Exclude<SuiteUnfinishedStatus, 'failed'>);
    }
  }

  const isComplete =
    report.expectedRuns > 0 &&
    report.completedRuns === report.expectedRuns &&
    report.missing.length === 0 &&
    report.duplicate.length === 0 &&
    report.unexpected.length === 0 &&
    report.unfinished.length === 0;
  if ((status === 'complete') !== isComplete) {
    return { ok: false, reason: 'Suite outcome status does not match its summary.' };
  }

  const seenGroupIdentities = new Set<string>();
  const groups: SuiteGroupDisplay[] = [];
  for (const group of report.groups) {
    if (
      !isPlainObject(group) ||
      !isSafeToken(group.corpusDigest) ||
      !isSafeCount(group.completedRuns, MAX_EXPECTED_RUNS) ||
      !isSafeCount(group.completedCases, 100000)
    ) {
      return { ok: false, reason: 'Malformed metric group entry.' };
    }
    const parsedDigests = parseConfigurationDigests(group.configurationDigests);
    if (!parsedDigests.ok) {
      return { ok: false, reason: parsedDigests.reason };
    }
    const groupIdentity = suiteGroupIdentity({
      corpusDigest: group.corpusDigest,
      configurationDigests: parsedDigests.value,
    });
    if (seenGroupIdentities.has(groupIdentity)) {
      return { ok: false, reason: 'Duplicate metric group identity in suite summary.' };
    }
    seenGroupIdentities.add(groupIdentity);
    const parsedMetrics = parseMetrics(group.metrics);
    if (!parsedMetrics.ok) {
      return { ok: false, reason: 'Malformed metric values in suite summary.' };
    }
    groups.push({
      corpusDigest: group.corpusDigest,
      configurationDigests: parsedDigests.value,
      completedRuns: group.completedRuns,
      completedCases: group.completedCases,
      metrics: parsedMetrics.value,
      timeToFirstReviewStatus: 'not_measured',
      costPerPrStatus: 'not_measured',
    });
  }

  return {
    ok: true,
    value: {
      runKind,
      runIdentity: report.runIdentity,
      status,
      expectedRuns: report.expectedRuns,
      completedRuns: report.completedRuns,
      missingCount: report.missing.length,
      duplicateCount: report.duplicate.length,
      unexpectedCount: report.unexpected.length,
      failedRunCount,
      otherUnfinishedStatuses,
      notification: notification as SuiteNotificationStatus,
      groups,
    },
  };
}

// Synthetic offline fixtures modeled on docs/evaluation/full-suite-results.md.
// Digests and metrics are illustrative only, not live runs or evaluation receipts.
export const syntheticSuiteFixtures: readonly unknown[] = [
  {
    notification: 'sent',
    report: {
      version: 1,
      runKind: 'nightly',
      runIdentity: '1111111111111111111111111111111111111111111111111111111111111111',
      status: 'partial',
      expectedRuns: 2,
      completedRuns: 1,
      missing: [
        {
          corpusDigest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          configurationDigest: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        },
      ],
      duplicate: [],
      unexpected: [],
      unfinished: [],
      groups: [
        {
          corpusDigest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          completedRuns: 1,
          completedCases: 24,
          metrics: {
            precision: 0.92,
            recall: 0.85,
            blockingPrecision: null,
            falseBlockRate: 0,
            inlineCommentsPerPr: 1.2,
          },
          timeToFirstReviewStatus: 'not_measured',
          costPerPrStatus: 'not_measured',
        },
      ],
    },
  },
  {
    notification: 'failed',
    report: {
      version: 1,
      runKind: 'nightly',
      runIdentity: '2222222222222222222222222222222222222222222222222222222222222222',
      status: 'partial',
      expectedRuns: 2,
      completedRuns: 1,
      missing: [],
      duplicate: [],
      unexpected: [],
      unfinished: [{ runId: 'run-failed-example-1', status: 'failed' }],
      groups: [
        {
          corpusDigest: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
          completedRuns: 1,
          completedCases: 16,
          metrics: {
            precision: 0.88,
            recall: null,
            blockingPrecision: 1,
            falseBlockRate: 0,
            inlineCommentsPerPr: 0,
          },
          timeToFirstReviewStatus: 'not_measured',
          costPerPrStatus: 'not_measured',
        },
      ],
    },
  },
  {
    notification: 'not-needed',
    report: {
      version: 1,
      runKind: 'pre-release',
      runIdentity: '3333333333333333333333333333333333333333333333333333333333333333',
      status: 'complete',
      expectedRuns: 2,
      completedRuns: 2,
      missing: [],
      duplicate: [],
      unexpected: [],
      unfinished: [],
      groups: [
        {
          corpusDigest: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
          completedRuns: 2,
          completedCases: 48,
          metrics: {
            precision: 0.94,
            recall: 0.9,
            blockingPrecision: 1,
            falseBlockRate: 0,
            inlineCommentsPerPr: 0.8,
          },
          timeToFirstReviewStatus: 'not_measured',
          costPerPrStatus: 'not_measured',
        },
      ],
    },
  },
];

function formatRate(value: number | null): string {
  if (value === null) return 'Unavailable';
  return `${(value * 100).toFixed(1)}%`;
}

function formatAverage(value: number | null): string {
  if (value === null) return 'Unavailable';
  return value.toFixed(1);
}

function formatRunKind(kind: SuiteRunKind): string {
  return kind === 'nightly' ? 'Nightly' : 'Pre-release';
}

function formatOutcome(status: SuiteOutcomeStatus): string {
  return status === 'complete' ? 'Outcome: Complete' : 'Outcome: Partial';
}

function formatNotification(status: SuiteNotificationStatus): string {
  if (status === 'not-needed') return 'Notification: Not needed';
  if (status === 'sent') return 'Notification: Sent';
  return 'Notification: Failed (evaluation outcome unaffected)';
}

function shortDigest(digest: string): string {
  return digest.length > 12 ? `${digest.slice(0, 12)}…` : digest;
}

function formatConfigurationDigests(digests: readonly string[]): string {
  if (digests.length === 0) return 'Configuration digests: Not provided';
  if (digests.length === 1) return `Configuration digest: ${digests[0]}`;
  return `Configuration digests (${digests.length}): ${digests.join(', ')}`;
}

function groupAccessibleLabel(group: SuiteGroupDisplay): string {
  const configurationPart =
    group.configurationDigests.length === 0
      ? 'configuration digests not provided'
      : group.configurationDigests.length === 1
        ? `configuration digest ${group.configurationDigests[0]}`
        : `${group.configurationDigests.length} configuration digests ${group.configurationDigests.join(', ')}`;
  return `Corpus ${group.corpusDigest}, ${configurationPart}`;
}

export function SuiteResults({
  entries = syntheticSuiteFixtures,
}: {
  readonly entries?: readonly unknown[];
}) {
  return (
    <section className={styles.suiteSection} aria-labelledby="suite-results">
      <h2 id="suite-results">Nightly and pre-release suite summaries</h2>
      <p>
        Synthetic offline fixtures modeled on the full-suite summary contract. These observations
        are separate from the sample agent time series and per-agent precision series on this page.
      </p>
      {entries.map((entry, index) => {
        const parsed = parseSuiteSummary(entry);
        if (!parsed.ok) {
          return (
            <article className={styles.suiteCard} key={`invalid-${index}`}>
              <h3>Suite summary {index + 1}</h3>
              <p className={styles.statusRow}>
                <span className={styles.statusLabel}>Outcome: Invalid summary input</span>
              </p>
              <p>This entry could not be displayed because validation failed: {parsed.reason}</p>
            </article>
          );
        }

        const summary = parsed.value;
        return (
          <article className={styles.suiteCard} key={`${summary.runKind}-${summary.runIdentity}`}>
            <h3>
              {formatRunKind(summary.runKind)} suite · {shortDigest(summary.runIdentity)}
            </h3>
            <p className={styles.statusRow}>
              <span className={styles.statusLabel}>{formatOutcome(summary.status)}</span>
              <span className={styles.statusLabel}>
                {summary.completedRuns} / {summary.expectedRuns} completed
              </span>
              <span className={styles.statusLabel}>{formatNotification(summary.notification)}</span>
            </p>
            {summary.expectedRuns === 0 && (
              <p>Empty expected matrix: no evidence of a completed suite.</p>
            )}
            <dl className={styles.suiteMeta}>
              <div>
                <dt>Run kind</dt>
                <dd>{formatRunKind(summary.runKind)}</dd>
              </div>
              <div>
                <dt>Failed runs</dt>
                <dd>Failed runs: {summary.failedRunCount}</dd>
              </div>
              <div>
                <dt>Missing data</dt>
                <dd>Missing data: {summary.missingCount}</dd>
              </div>
              {summary.otherUnfinishedStatuses.length > 0 && (
                <div>
                  <dt>Other unfinished runs</dt>
                  <dd>
                    Other unfinished runs: {summary.otherUnfinishedStatuses.length} (
                    {summary.otherUnfinishedStatuses.join(', ')})
                  </dd>
                </div>
              )}
              {summary.duplicateCount > 0 && (
                <div>
                  <dt>Duplicate slots</dt>
                  <dd>Duplicate slots: {summary.duplicateCount}</dd>
                </div>
              )}
              {summary.unexpectedCount > 0 && (
                <div>
                  <dt>Unexpected runs</dt>
                  <dd>Unexpected runs: {summary.unexpectedCount}</dd>
                </div>
              )}
            </dl>
            {summary.groups.length === 0 ? (
              <p>No metrics available.</p>
            ) : (
              summary.groups.map((group) => (
                <div
                  className={styles.suiteGroup}
                  key={suiteGroupIdentity(group)}
                  role="group"
                  aria-label={groupAccessibleLabel(group)}
                >
                  <p>
                    Corpus {shortDigest(group.corpusDigest)} · {group.completedRuns} completed{' '}
                    {group.completedRuns === 1 ? 'run' : 'runs'} · {group.completedCases} completed{' '}
                    {group.completedCases === 1 ? 'case' : 'cases'}
                  </p>
                  <p>{formatConfigurationDigests(group.configurationDigests)}</p>
                  {group.metrics === null ? (
                    <p>No metrics available for this corpus group.</p>
                  ) : (
                    <ul>
                      <li>Precision: {formatRate(group.metrics.precision)}</li>
                      <li>Recall: {formatRate(group.metrics.recall)}</li>
                      <li>Blocking precision: {formatRate(group.metrics.blockingPrecision)}</li>
                      <li>False-block rate: {formatRate(group.metrics.falseBlockRate)}</li>
                      <li>
                        Inline comments per PR: {formatAverage(group.metrics.inlineCommentsPerPr)}
                      </li>
                      <li>Time to first review: Not measured</li>
                      <li>Cost per PR: Not measured</li>
                    </ul>
                  )}
                </div>
              ))
            )}
          </article>
        );
      })}
    </section>
  );
}
