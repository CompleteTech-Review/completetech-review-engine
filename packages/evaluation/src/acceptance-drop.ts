import type { FeedbackPrecisionSeriesPoint } from './feedback-precision.js';

export interface AcceptanceDropOptions {
  readonly tolerance: number;
  readonly minimumDecisions: number;
}

export interface AcceptanceDropCandidate {
  readonly previous: FeedbackPrecisionSeriesPoint;
  readonly current: FeedbackPrecisionSeriesPoint;
  readonly drop: number;
  readonly findingIds: readonly string[];
}

const dimensions = ['agentId', 'preset', 'provider', 'model', 'modelRevision'] as const;

function instant(value: string): { seconds: number; fraction: string } {
  const match = /^(\d{4}|\+\d{6})-(\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(value);
  if (!match) throw new Error('Invalid observation time');
  const whole = `${match[1]}-${match[2]}Z`;
  const seconds = Date.parse(whole);
  if (
    !Number.isFinite(seconds) ||
    new Date(seconds).toISOString().replace('.000Z', 'Z') !== whole
  ) {
    throw new Error('Invalid observation time');
  }
  return { seconds, fraction: (match[3] ?? '').replace(/0+$/, '') };
}

function validate(point: FeedbackPrecisionSeriesPoint): void {
  for (const key of dimensions) {
    const value = point[key];
    if (value !== null && (typeof value !== 'string' || value.trim().length === 0)) {
      throw new Error('Invalid group dimension');
    }
  }
  if (!point.agentId) throw new Error('Invalid agent');
  const { accepted, rejected, undetermined, findings, precision } = point;
  if (
    ![accepted, rejected, undetermined, findings].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    accepted + rejected + undetermined !== findings ||
    precision !== (accepted + rejected ? accepted / (accepted + rejected) : null)
  ) {
    throw new Error('Invalid observation counts');
  }
}

/** Compare a caller-selected consecutive pair of series snapshots. */
export function acceptanceDrop(
  previous: FeedbackPrecisionSeriesPoint | null,
  current: FeedbackPrecisionSeriesPoint | null,
  findingIds: readonly string[],
  options: AcceptanceDropOptions,
): AcceptanceDropCandidate | null {
  if (
    !Number.isFinite(options.tolerance) ||
    options.tolerance < 0 ||
    options.tolerance > 1 ||
    !Number.isSafeInteger(options.minimumDecisions) ||
    options.minimumDecisions < 1
  ) {
    throw new Error('Invalid acceptance drop options');
  }
  if (!Array.isArray(findingIds) || findingIds.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new Error('Invalid finding IDs');
  }
  if (previous === null || current === null) return null;
  validate(previous);
  validate(current);
  const before = instant(previous.asOf);
  const after = instant(current.asOf);
  if (
    before.seconds > after.seconds ||
    (before.seconds === after.seconds && before.fraction >= after.fraction)
  ) {
    throw new Error('Observations must be in chronological order');
  }
  if (dimensions.some((key) => previous[key] === null || previous[key] !== current[key]))
    return null;
  if (
    previous.accepted + previous.rejected < options.minimumDecisions ||
    current.accepted + current.rejected < options.minimumDecisions ||
    previous.precision === null ||
    current.precision === null
  )
    return null;
  const previousTotal = BigInt(previous.accepted) + BigInt(previous.rejected);
  const currentTotal = BigInt(current.accepted) + BigInt(current.rejected);
  const numerator =
    BigInt(previous.accepted) * currentTotal - BigInt(current.accepted) * previousTotal;
  const denominator = previousTotal * currentTotal;
  // Interpret the caller's number by its shortest decimal representation.
  const [mantissa, exponent = '0'] = options.tolerance.toString().split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const toleranceInteger = BigInt(whole! + fraction);
  const scale = fraction.length - Number(exponent);
  const toleranceNumerator =
    scale < 0 ? toleranceInteger * 10n ** BigInt(-scale) : toleranceInteger;
  const toleranceDenominator = scale > 0 ? 10n ** BigInt(scale) : 1n;
  if (numerator * toleranceDenominator <= toleranceNumerator * denominator) return null;
  const drop = Number(numerator) / Number(denominator);
  return {
    previous: { ...previous },
    current: { ...current },
    drop,
    findingIds: [...new Set(findingIds)].sort(),
  };
}
