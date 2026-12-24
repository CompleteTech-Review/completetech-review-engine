/** Synthetic or otherwise pre-validated cohort inputs; this function does not collect evidence. */
export interface FirstReviewUnit {
  /** Opaque identity of one accepted, immutable review run. */
  id: string;
  admittedAtMs: number;
  /** Verified PR-review receipt times for this exact run, including possible retries. */
  receiptTimesMs: readonly number[];
  /** Failure time, if known; a verified receipt takes precedence. */
  failedAtMs: number | null;
}

export interface FirstReviewCohort {
  size: number;
  completed: number;
  pending: number;
  failed: number;
  late: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

/**
 * Summarize admissions in [startMs, endMs), observed through asOfMs.
 * Percentiles use the nearest-rank method over completed durations only. Late
 * counts completed durations above deadlineMs and unfinished runs older than it;
 * it overlaps completed, pending, and failed. Null percentiles mean no completions.
 * Inputs must already establish receipt authenticity and exact run binding.
 */
export function summarizeFirstReviewCohort(
  units: readonly FirstReviewUnit[],
  window: { startMs: number; endMs: number; asOfMs: number; deadlineMs: number },
): FirstReviewCohort {
  const { startMs, endMs, asOfMs, deadlineMs } = window;
  if (
    ![startMs, endMs, asOfMs, deadlineMs].every(Number.isSafeInteger) ||
    startMs < 0 ||
    startMs >= endMs ||
    asOfMs < endMs ||
    deadlineMs < 0
  ) {
    throw new RangeError('Invalid cohort window');
  }
  const seen = new Set<string>();
  const durations: number[] = [];
  let size = 0;
  let pending = 0;
  let failed = 0;
  let late = 0;
  for (const unit of units) {
    if (
      !unit.id ||
      seen.has(unit.id) ||
      !Number.isSafeInteger(unit.admittedAtMs) ||
      unit.admittedAtMs < 0
    ) {
      throw new RangeError('Invalid or duplicate review unit');
    }
    seen.add(unit.id);
    if (
      unit.failedAtMs !== null &&
      (!Number.isSafeInteger(unit.failedAtMs) || unit.failedAtMs < unit.admittedAtMs)
    ) {
      throw new RangeError('Invalid failure time');
    }
    if (
      unit.receiptTimesMs.some((time) => !Number.isSafeInteger(time) || time < unit.admittedAtMs)
    ) {
      throw new RangeError('Invalid receipt time');
    }
    if (unit.admittedAtMs < startMs || unit.admittedAtMs >= endMs) continue;
    size++;
    const receipts = unit.receiptTimesMs.filter((time) => time <= asOfMs);
    if (receipts.length > 0) {
      const duration =
        receipts.reduce((earliest, time) => Math.min(earliest, time)) - unit.admittedAtMs;
      durations.push(duration);
      if (duration > deadlineMs) late++;
    } else {
      if (unit.failedAtMs !== null && unit.failedAtMs <= asOfMs) failed++;
      else pending++;
      if (asOfMs - unit.admittedAtMs > deadlineMs) late++;
    }
  }
  durations.sort((a, b) => a - b);
  const percentile = (p: number): number | null =>
    durations.length === 0 ? null : durations[Math.ceil(p * durations.length) - 1]!;
  return {
    size,
    completed: durations.length,
    pending,
    failed,
    late,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
  };
}
