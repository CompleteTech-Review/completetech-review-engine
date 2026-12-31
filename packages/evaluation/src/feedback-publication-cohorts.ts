import { CapturedFeedbackSignalSchema } from '@ctr/core';
import {
  FeedbackPrecisionError,
  scoreFeedbackPrecisionSeries,
  type FeedbackPrecisionSeriesPoint,
  type FeedbackRunMetadata,
  type FeedbackSeriesFinding,
} from './feedback-precision.js';

/** A caller supplied observation of when a run became public. */
export interface FeedbackRunPublication {
  readonly reviewRunId: string;
  readonly publishedAt: string;
}

/** A caller supplied observation of when a finding became public. */
export interface FeedbackFindingPublication {
  readonly findingId: string;
  readonly publishedAt: string;
}

const LIMIT = 1_000_000;
const RFC3339 = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/;

interface Instant {
  readonly seconds: number;
  readonly fraction: string;
}

function instant(value: string): Instant {
  const match = RFC3339.exec(value)!;
  return {
    seconds: Date.parse(`${match[1]}${match[3]}`),
    fraction: (match[2] ?? '').replace(/0+$/, ''),
  };
}

function compare(a: Instant, b: Instant): number {
  if (a.seconds !== b.seconds) return a.seconds - b.seconds;
  const width = Math.max(a.fraction.length, b.fraction.length);
  const left = a.fraction.padEnd(width, '0');
  const right = b.fraction.padEnd(width, '0');
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Score changing historical cohorts from trusted offline publication observations.
 * A finding is eligible only after both its run and its own publication instant.
 */
export function scoreFeedbackPrecisionPublicationCohorts(
  findings: readonly FeedbackSeriesFinding[],
  signalInputs: readonly unknown[],
  runInputs: readonly FeedbackRunMetadata[],
  runPublicationInputs: readonly FeedbackRunPublication[],
  findingPublicationInputs: readonly FeedbackFindingPublication[],
  boundaries: readonly string[],
): FeedbackPrecisionSeriesPoint[] {
  // Callers can supply mutable objects, getters, or exotic prototypes. Copy only
  // plain data before validation so every later cohort uses the exact evidence
  // that was validated and getters cannot change identity or provenance mid-call.
  const snapshot = snapshotPlainData([
    findings,
    signalInputs,
    runInputs,
    runPublicationInputs,
    findingPublicationInputs,
    boundaries,
  ]);
  const [
    cleanFindings,
    cleanSignals,
    cleanRuns,
    cleanRunPublications,
    cleanFindingPublications,
    cleanBoundaries,
  ] = snapshot as [
    FeedbackSeriesFinding[],
    unknown[],
    FeedbackRunMetadata[],
    FeedbackRunPublication[],
    FeedbackFindingPublication[],
    string[],
  ];
  if (
    cleanFindings.length > 100_000 ||
    cleanSignals.length > 100_000 ||
    cleanRuns.length > 100_000 ||
    cleanRunPublications.length > 100_000 ||
    cleanFindingPublications.length > 100_000 ||
    cleanBoundaries.length > 100_000 ||
    (cleanFindings.length + cleanSignals.length) * (cleanBoundaries.length + 1) > LIMIT
  ) {
    throw new FeedbackPrecisionError('too_many');
  }

  // Validate each full collection before any publication-based exclusion. Empty
  // boundaries make the scorer validate findings, signals, run metadata and all
  // signal attribution without doing a cohort score.
  scoreFeedbackPrecisionSeries(cleanFindings, cleanSignals, cleanRuns, []);
  scoreFeedbackPrecisionSeries([], [], [], cleanBoundaries);

  const knownRuns = new Set([
    ...cleanFindings.map(({ reviewRunId }) => reviewRunId),
    ...cleanRuns.map(({ reviewRunId }) => reviewRunId),
  ]);
  const runPublications = publicationMap(
    cleanRunPublications,
    'reviewRunId',
    knownRuns,
    'run_publication',
    'unknown_run_publication',
  );
  const findingPublications = publicationMap(
    cleanFindingPublications,
    'findingId',
    new Set(cleanFindings.map(({ findingId }) => findingId)),
    'finding_publication',
    'unknown_finding_publication',
  );
  if (runPublications.size !== knownRuns.size) {
    throw new FeedbackPrecisionError('missing_run_publication');
  }
  if (findingPublications.size !== cleanFindings.length) {
    throw new FeedbackPrecisionError('missing_finding_publication');
  }

  const sortedBoundaries = cleanBoundaries
    .map((value) => ({ value, at: instant(value) }))
    .sort((a, b) => compare(a.at, b.at));
  const output: { readonly row: FeedbackPrecisionSeriesPoint; readonly at: Instant }[] = [];
  for (const boundary of sortedBoundaries) {
    const publishedRuns = new Set(
      [...runPublications]
        .filter(([, at]) => compare(at, boundary.at) <= 0)
        .map(([reviewRunId]) => reviewRunId),
    );
    const cohort = cleanFindings.filter(
      ({ findingId, reviewRunId }) =>
        publishedRuns.has(reviewRunId) &&
        compare(findingPublications.get(findingId)!, boundary.at) <= 0,
    );
    const ids = new Set(cohort.map(({ findingId }) => findingId));
    const signals = cleanSignals.filter(
      (input) =>
        typeof input === 'object' &&
        input !== null &&
        'findingId' in input &&
        typeof input.findingId === 'string' &&
        ids.has(input.findingId),
    );
    const cohortRuns = new Set(cohort.map(({ reviewRunId }) => reviewRunId));
    const runs = cleanRuns.filter(({ reviewRunId }) => cohortRuns.has(reviewRunId));
    output.push(
      ...scoreFeedbackPrecisionSeries(cohort, signals, runs, [boundary.value]).map((row) => ({
        row,
        at: boundary.at,
      })),
    );
  }
  output.sort((a, b) => {
    for (const key of ['agentId', 'preset', 'provider', 'model', 'modelRevision'] as const) {
      const left = a.row[key];
      const right = b.row[key];
      if (left === right) continue;
      if (left === null) return -1;
      if (right === null) return 1;
      if (left < right) return -1;
      if (left > right) return 1;
    }
    return compare(a.at, b.at);
  });
  return output.map(({ row }) => row);
}

function snapshotPlainData(value: unknown): unknown {
  let visited = 0;
  const active = new WeakSet<object>();
  const copy = (input: unknown, depth: number): unknown => {
    if (input === null || typeof input !== 'object') return input;
    if (depth > 32 || ++visited > 2_000_000 || active.has(input)) {
      throw new FeedbackPrecisionError('unsupported_input');
    }
    active.add(input);
    let result: unknown;
    if (Array.isArray(input)) {
      const descriptors = Object.getOwnPropertyDescriptors(input);
      const length = (descriptors.length as unknown as PropertyDescriptor | undefined)?.value;
      if (!Number.isSafeInteger(length) || length < 0) {
        throw new FeedbackPrecisionError('unsupported_input');
      }
      const output: unknown[] = [];
      for (let index = 0; index < length; index++) {
        const descriptor = descriptors[String(index)];
        if (descriptor === undefined || !('value' in descriptor)) {
          throw new FeedbackPrecisionError('unsupported_input');
        }
        output.push(copy(descriptor.value, depth + 1));
      }
      if (
        Reflect.ownKeys(descriptors).some(
          (key) => key !== 'length' && !/^(0|[1-9]\d*)$/.test(String(key)),
        )
      ) {
        throw new FeedbackPrecisionError('unsupported_input');
      }
      result = output;
    } else {
      const prototype = Object.getPrototypeOf(input);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new FeedbackPrecisionError('unsupported_input');
      }
      const descriptors = Object.getOwnPropertyDescriptors(input);
      const output: Record<string, unknown> = {};
      for (const key of Reflect.ownKeys(descriptors)) {
        if (typeof key !== 'string') throw new FeedbackPrecisionError('unsupported_input');
        const descriptor = descriptors[key]!;
        if (!descriptor.enumerable || !('value' in descriptor)) {
          throw new FeedbackPrecisionError('unsupported_input');
        }
        output[key] = copy(descriptor.value, depth + 1);
      }
      result = output;
    }
    active.delete(input);
    return result;
  };
  return copy(value, 0);
}

function publicationMap<T extends 'reviewRunId' | 'findingId'>(
  inputs: readonly (Record<T, string> & { readonly publishedAt: string })[],
  identityKey: T,
  known: ReadonlySet<string>,
  invalidReason: string,
  unknownReason: string,
): Map<string, Instant> {
  const result = new Map<string, Instant>();
  for (const input of inputs) {
    if (
      input === null ||
      typeof input !== 'object' ||
      !CapturedFeedbackSignalSchema.shape.occurredAt.safeParse(input.publishedAt).success
    ) {
      throw new FeedbackPrecisionError(invalidReason);
    }
    const identity = input[identityKey];
    if (typeof identity !== 'string' || identity.length === 0) {
      throw new FeedbackPrecisionError(invalidReason);
    }
    if (!known.has(identity)) throw new FeedbackPrecisionError(unknownReason);
    if (result.has(identity))
      throw new FeedbackPrecisionError(`duplicate_${identityKey}_publication`);
    result.set(identity, instant(input.publishedAt));
  }
  return result;
}
