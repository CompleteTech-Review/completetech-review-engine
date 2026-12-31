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

type PointSnapshot = FeedbackPrecisionSeriesPoint;

function snapshotPoint(point: FeedbackPrecisionSeriesPoint): PointSnapshot {
  return {
    agentId: point.agentId,
    preset: point.preset,
    provider: point.provider,
    model: point.model,
    modelRevision: point.modelRevision,
    asOf: point.asOf,
    findings: point.findings,
    accepted: point.accepted,
    rejected: point.rejected,
    undetermined: point.undetermined,
    precision: point.precision,
  };
}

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

function validate(point: PointSnapshot): void {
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
  const tolerance = options.tolerance;
  const minimumDecisions = options.minimumDecisions;
  if (
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    tolerance > 1 ||
    !Number.isSafeInteger(minimumDecisions) ||
    minimumDecisions < 1
  ) {
    throw new Error('Invalid acceptance drop options');
  }
  if (!Array.isArray(findingIds)) {
    throw new Error('Invalid finding IDs');
  }
  const capturedFindingIds: string[] = [];
  for (let index = 0; index < findingIds.length; index += 1) {
    const id: unknown = findingIds[index];
    if (typeof id !== 'string' || !id.trim()) throw new Error('Invalid finding IDs');
    capturedFindingIds.push(id);
  }
  if (previous === null || current === null) return null;
  const beforePoint = snapshotPoint(previous);
  const afterPoint = snapshotPoint(current);
  validate(beforePoint);
  validate(afterPoint);
  const before = instant(beforePoint.asOf);
  const after = instant(afterPoint.asOf);
  if (
    before.seconds > after.seconds ||
    (before.seconds === after.seconds && before.fraction >= after.fraction)
  ) {
    throw new Error('Observations must be in chronological order');
  }
  if (dimensions.some((key) => beforePoint[key] === null || beforePoint[key] !== afterPoint[key]))
    return null;
  if (
    beforePoint.accepted + beforePoint.rejected < minimumDecisions ||
    afterPoint.accepted + afterPoint.rejected < minimumDecisions ||
    beforePoint.precision === null ||
    afterPoint.precision === null
  )
    return null;
  const previousTotal = BigInt(beforePoint.accepted) + BigInt(beforePoint.rejected);
  const currentTotal = BigInt(afterPoint.accepted) + BigInt(afterPoint.rejected);
  const numerator =
    BigInt(beforePoint.accepted) * currentTotal - BigInt(afterPoint.accepted) * previousTotal;
  const denominator = previousTotal * currentTotal;
  // Interpret the caller's number by its shortest decimal representation.
  const [mantissa, exponent = '0'] = tolerance.toString().split('e');
  const [whole, fraction = ''] = mantissa!.split('.');
  const toleranceInteger = BigInt(whole! + fraction);
  const scale = fraction.length - Number(exponent);
  const toleranceNumerator =
    scale < 0 ? toleranceInteger * 10n ** BigInt(-scale) : toleranceInteger;
  const toleranceDenominator = scale > 0 ? 10n ** BigInt(scale) : 1n;
  if (numerator * toleranceDenominator <= toleranceNumerator * denominator) return null;
  const drop = Number(numerator) / Number(denominator);
  return {
    previous: beforePoint,
    current: afterPoint,
    drop,
    findingIds: [...new Set(capturedFindingIds)].sort(),
  };
}
