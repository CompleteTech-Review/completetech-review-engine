import type { EvaluationCaseResult, EvaluationStatus } from '@ctr/db';

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const HASH = /^[0-9a-f]{64}$/;
const statuses: readonly (EvaluationStatus | 'not_run')[] = [
  'completed',
  'failed',
  'cancelled',
  'timed_out',
  'incomplete',
  'not_run',
];
const keys = [
  'caseId',
  'caseDigest',
  'headDigest',
  'resultDigest',
  'status',
  'truePositives',
  'falsePositives',
  'falseNegatives',
  'blockingTruePositives',
  'blockingFalsePositives',
  'expectedFindings',
  'actualFindings',
  'clean',
  'falseBlock',
  'inlineComments',
  'elapsedMs',
  'inputTokens',
  'outputTokens',
] as const;

function integer(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000
  );
}

/** Mirrors the retained evaluation store's row contract for offline receipts. */
export function isValidRecordedCaseResult(value: unknown): value is EvaluationCaseResult {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== [...keys].sort().join(',')
  )
    return false;
  const row = value as Record<(typeof keys)[number], unknown>;
  if (
    typeof row.caseId !== 'string' ||
    !ID.test(row.caseId) ||
    typeof row.caseDigest !== 'string' ||
    !HASH.test(row.caseDigest) ||
    typeof row.headDigest !== 'string' ||
    !HASH.test(row.headDigest) ||
    !statuses.includes(row.status as EvaluationStatus | 'not_run') ||
    (row.status === 'not_run'
      ? row.resultDigest !== null
      : typeof row.resultDigest !== 'string' || !HASH.test(row.resultDigest)) ||
    ![
      row.truePositives,
      row.falsePositives,
      row.falseNegatives,
      row.blockingTruePositives,
      row.blockingFalsePositives,
      row.expectedFindings,
      row.actualFindings,
      row.inlineComments,
      row.inputTokens,
      row.outputTokens,
    ].every(integer) ||
    typeof row.elapsedMs !== 'number' ||
    !Number.isFinite(row.elapsedMs) ||
    row.elapsedMs < 0 ||
    row.elapsedMs > 120_000 ||
    typeof row.clean !== 'boolean' ||
    typeof row.falseBlock !== 'boolean'
  )
    return false;

  const result = value as EvaluationCaseResult;
  if (
    result.clean !== (result.expectedFindings === 0) ||
    (result.falseBlock && (!result.clean || result.status !== 'completed')) ||
    result.blockingTruePositives > result.truePositives ||
    result.blockingFalsePositives > result.falsePositives ||
    result.inlineComments > result.actualFindings
  )
    return false;
  return result.status === 'completed'
    ? result.truePositives + result.falseNegatives === result.expectedFindings &&
        result.truePositives + result.falsePositives === result.actualFindings
    : result.truePositives === 0 &&
        result.falsePositives === 0 &&
        result.falseNegatives === 0 &&
        result.blockingTruePositives === 0 &&
        result.blockingFalsePositives === 0 &&
        result.actualFindings === 0 &&
        result.inlineComments === 0 &&
        !result.falseBlock &&
        (result.status !== 'not_run' ||
          (result.elapsedMs === 0 && result.inputTokens === 0 && result.outputTokens === 0));
}
