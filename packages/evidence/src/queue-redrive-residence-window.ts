/** Offline comparison of dead-letter retention against minimum investigation window after source residence. */
export const QUEUE_REDRIVE_RESIDENCE_WINDOW_VERSION = '1.0.0';

const MAX_PAIRS = 1000;

export type TimeUnit = 'ns' | 'us' | 'ms' | 's' | 'm' | 'h' | 'd';

export type DestinationClockPolicy =
  'original-enqueue' | 'destination-enqueue' | 'ambiguous' | 'unspecified';

export interface DurationValue {
  readonly value: number;
  readonly unit: TimeUnit;
}

export interface QueueSourceLocation {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface QueueRef {
  readonly queueId: string;
  readonly location: QueueSourceLocation;
}

export interface QueueRedriveResidencePair {
  readonly sourceQueue: QueueRef;
  readonly destinationQueue: QueueRef;
  readonly timestampPolicy?: DestinationClockPolicy;
  readonly maxSourceResidence?: DurationValue;
  readonly deadLetterRetention?: DurationValue;
  readonly minInvestigationWindow?: DurationValue;
}

export interface QueueRedriveResidenceWindowInput {
  readonly base: readonly QueueRedriveResidencePair[];
  readonly head: readonly QueueRedriveResidencePair[];
}

export type ResidenceWindowInconclusiveReason = 'ambiguous-timestamp-policy' | 'incomplete-policy';

export type ResidenceWindowComparisonStatus =
  'meets-window' | 'newly-unmet' | 'unchanged-failure' | 'unmet-from-inconclusive' | 'inconclusive';

interface CheckBase {
  readonly sourceQueue: QueueRef;
  readonly destinationQueue: QueueRef;
  readonly evidenceLevel: 'model_inferred';
  readonly validatorVersion: typeof QUEUE_REDRIVE_RESIDENCE_WINDOW_VERSION;
  readonly retargetedFrom: readonly string[];
}

export type PairEvaluation =
  | (CheckBase & {
      readonly status: 'meets-window' | 'unmet';
      readonly timestampPolicy: 'original-enqueue' | 'destination-enqueue';
      readonly maxSourceResidenceNs: string;
      readonly deadLetterRetentionNs: string;
      readonly minInvestigationWindowNs: string;
      readonly remainingRetentionAfterTransferNs: string;
      readonly headroomNs: string;
      readonly shortfallNs: string;
      readonly expiredBeforeTransfer: boolean;
      readonly exactBoundary: boolean;
    })
  | (CheckBase & {
      readonly status: 'inconclusive';
      readonly reason: ResidenceWindowInconclusiveReason;
      readonly timestampPolicy?: DestinationClockPolicy;
    });

export type QueueRedriveResidenceCheck = PairEvaluation & {
  readonly comparison: ResidenceWindowComparisonStatus;
  readonly baseStatus: 'meets-window' | 'unmet' | 'inconclusive' | 'absent';
};

export interface QueueRedriveResidenceWindowResult {
  readonly validatorVersion: typeof QUEUE_REDRIVE_RESIDENCE_WINDOW_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly checks: readonly QueueRedriveResidenceCheck[];
  readonly newlyUnmet: readonly QueueRedriveResidenceCheck[];
}

const UNIT_TO_NANOSECONDS: Record<TimeUnit, bigint> = {
  ns: 1n,
  us: 1_000n,
  ms: 1_000_000n,
  s: 1_000_000_000n,
  m: 60_000_000_000n,
  h: 3_600_000_000_000n,
  d: 86_400_000_000_000n,
};

const invalid: () => never = () => {
  throw new Error('invalid normalized input');
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isSafePath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value)
  );
}

function isValidLocation(value: unknown): value is QueueSourceLocation {
  if (!isRecord(value)) return false;
  return (
    isIdentifier(value.repository) &&
    isIdentifier(value.revision) &&
    isSafePath(value.path) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line > 0
  );
}

function copyQueueRef(value: unknown): QueueRef {
  if (!isRecord(value)) invalid();
  if (!isIdentifier(value.queueId)) invalid();
  if (!isValidLocation(value.location)) invalid();
  return {
    queueId: value.queueId,
    location: {
      repository: value.location.repository,
      revision: value.location.revision,
      path: value.location.path,
      line: value.location.line,
    },
  };
}

function isTimeUnit(value: unknown): value is TimeUnit {
  return (
    value === 'ns' ||
    value === 'us' ||
    value === 'ms' ||
    value === 's' ||
    value === 'm' ||
    value === 'h' ||
    value === 'd'
  );
}

function parseDurationNs(value: unknown): bigint | null {
  if (value === undefined) return null;
  if (!isRecord(value)) invalid();
  if (!isTimeUnit(value.unit)) invalid();
  if (typeof value.value !== 'number' || !Number.isSafeInteger(value.value) || value.value < 0) {
    return null;
  }
  return BigInt(value.value) * UNIT_TO_NANOSECONDS[value.unit];
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function pairKey(sourceQueueId: string, destinationQueueId: string): string {
  return `${sourceQueueId}\0${destinationQueueId}`;
}

function compareChecks(a: QueueRedriveResidenceCheck, b: QueueRedriveResidenceCheck): number {
  return (
    compareText(a.sourceQueue.queueId, b.sourceQueue.queueId) ||
    compareText(a.destinationQueue.queueId, b.destinationQueue.queueId) ||
    compareText(a.sourceQueue.location.repository, b.sourceQueue.location.repository) ||
    compareText(a.sourceQueue.location.revision, b.sourceQueue.location.revision) ||
    compareText(a.sourceQueue.location.path, b.sourceQueue.location.path) ||
    a.sourceQueue.location.line - b.sourceQueue.location.line
  );
}

function evaluatePair(
  pair: QueueRedriveResidencePair,
  retargetedFrom: readonly string[],
): PairEvaluation {
  if (!isRecord(pair)) invalid();

  const sourceQueue = copyQueueRef(pair.sourceQueue);
  const destinationQueue = copyQueueRef(pair.destinationQueue);

  const base: CheckBase = {
    sourceQueue,
    destinationQueue,
    evidenceLevel: 'model_inferred',
    validatorVersion: QUEUE_REDRIVE_RESIDENCE_WINDOW_VERSION,
    retargetedFrom,
  };

  if (
    pair.timestampPolicy !== 'original-enqueue' &&
    pair.timestampPolicy !== 'destination-enqueue'
  ) {
    return {
      ...base,
      status: 'inconclusive',
      reason: 'ambiguous-timestamp-policy',
      ...(pair.timestampPolicy !== undefined ? { timestampPolicy: pair.timestampPolicy } : {}),
    };
  }

  const maxSourceResidenceNs = parseDurationNs(pair.maxSourceResidence);
  const deadLetterRetentionNs = parseDurationNs(pair.deadLetterRetention);
  const minInvestigationWindowNs = parseDurationNs(pair.minInvestigationWindow);

  if (
    maxSourceResidenceNs === null ||
    deadLetterRetentionNs === null ||
    minInvestigationWindowNs === null
  ) {
    return {
      ...base,
      status: 'inconclusive',
      reason: 'incomplete-policy',
      timestampPolicy: pair.timestampPolicy,
    };
  }

  const remainingAfterTransferNs =
    pair.timestampPolicy === 'original-enqueue'
      ? deadLetterRetentionNs - maxSourceResidenceNs
      : deadLetterRetentionNs;

  const expiredBeforeTransfer =
    pair.timestampPolicy === 'original-enqueue' && remainingAfterTransferNs < 0n;

  const deltaNs = remainingAfterTransferNs - minInvestigationWindowNs;
  const meetsWindow = deltaNs >= 0n;
  const headroomNs = meetsWindow ? deltaNs : 0n;
  const shortfallNs = meetsWindow ? 0n : -deltaNs;

  return {
    ...base,
    status: meetsWindow ? 'meets-window' : 'unmet',
    timestampPolicy: pair.timestampPolicy,
    maxSourceResidenceNs: maxSourceResidenceNs.toString(),
    deadLetterRetentionNs: deadLetterRetentionNs.toString(),
    minInvestigationWindowNs: minInvestigationWindowNs.toString(),
    remainingRetentionAfterTransferNs: remainingAfterTransferNs.toString(),
    headroomNs: headroomNs.toString(),
    shortfallNs: shortfallNs.toString(),
    expiredBeforeTransfer,
    exactBoundary: deltaNs === 0n,
  };
}

function indexSnapshot(pairs: unknown): {
  readonly byKey: Map<string, PairEvaluation>;
  readonly destinationsBySource: Map<string, Set<string>>;
} {
  if (!Array.isArray(pairs) || pairs.length > MAX_PAIRS) invalid();

  const byKey = new Map<string, PairEvaluation>();
  const destinationsBySource = new Map<string, Set<string>>();

  for (const raw of pairs) {
    const evaluation = evaluatePair(raw as QueueRedriveResidencePair, []);
    const key = pairKey(evaluation.sourceQueue.queueId, evaluation.destinationQueue.queueId);
    if (byKey.has(key)) invalid();
    byKey.set(key, evaluation);

    let destinations = destinationsBySource.get(evaluation.sourceQueue.queueId);
    if (!destinations) {
      destinations = new Set<string>();
      destinationsBySource.set(evaluation.sourceQueue.queueId, destinations);
    }
    destinations.add(evaluation.destinationQueue.queueId);
  }

  return { byKey, destinationsBySource };
}

/**
 * Compares caller-normalized source-to-dead-letter queue pairs between base and head revisions.
 * Identifies only newly unmet investigation windows using exact normalized nanosecond arithmetic.
 * Does not infer broker defaults, consider drain rates or capacity, or contact live queues.
 */
export function assessQueueRedriveResidenceWindow(
  input: QueueRedriveResidenceWindowInput,
): QueueRedriveResidenceWindowResult {
  if (!isRecord(input)) invalid();

  const baseIndex = indexSnapshot(input.base);
  const headIndex = indexSnapshot(input.head);

  const checks: QueueRedriveResidenceCheck[] = [];

  for (const [key, headEval] of headIndex.byKey) {
    const baseEval = baseIndex.byKey.get(key);
    const baseStatus = baseEval ? baseEval.status : 'absent';

    let retargetedFrom: readonly string[] = [];
    if (!baseEval) {
      const priorDestinations = baseIndex.destinationsBySource.get(headEval.sourceQueue.queueId);
      if (priorDestinations) {
        retargetedFrom = [...priorDestinations].sort(compareText);
      }
    }

    let comparison: ResidenceWindowComparisonStatus;
    if (headEval.status === 'meets-window') {
      comparison = 'meets-window';
    } else if (headEval.status === 'inconclusive') {
      comparison = 'inconclusive';
    } else if (baseStatus === 'unmet') {
      comparison = 'unchanged-failure';
    } else if (baseStatus === 'inconclusive') {
      comparison = 'unmet-from-inconclusive';
    } else {
      comparison = 'newly-unmet';
    }

    checks.push({
      ...headEval,
      retargetedFrom,
      comparison,
      baseStatus,
    });
  }

  checks.sort(compareChecks);
  const newlyUnmet = checks.filter((check) => check.comparison === 'newly-unmet');

  return {
    validatorVersion: QUEUE_REDRIVE_RESIDENCE_WINDOW_VERSION,
    evidenceLevel: 'model_inferred',
    checks,
    newlyUnmet,
  };
}
