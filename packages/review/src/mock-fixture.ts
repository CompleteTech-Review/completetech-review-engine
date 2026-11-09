import {
  ProviderError,
  ProviderFinishReasonSchema,
  ProviderUsageSchema,
  normalizeProviderError,
  type ProviderErrorKind,
  type ProviderFinishReason,
  type ProviderUsage,
} from '@ctr/core';

/**
 * One scripted outcome for a mock invocation. Fixtures are plain data, so a test
 * states exactly what the provider returns and no network is used.
 *
 * `rawError` is a provider-shaped value (for example `{ status: 429 }`). It goes
 * through `normalizeProviderError`, so the mock exercises the same normalization a
 * real adapter applies.
 *
 * A malformed fixture is a programming error in the test, not a provider failure. It
 * throws a `TypeError` or `RangeError` and is never normalized into a `ProviderError`.
 */
export type MockProviderFixture =
  | {
      readonly outcome: 'success';
      readonly text: string;
      readonly usage: ProviderUsage;
      readonly finishReason?: ProviderFinishReason;
      /**
       * Fail the stream after this many `text_delta` events have been yielded. Must be
       * an integer from 0 to the number of deltas, so 0 fails before the first delta
       * and the number of deltas fails after all of them, before `completed`.
       */
      readonly streamFailure?: { readonly afterChunks: number; readonly rawError: unknown };
    }
  | { readonly outcome: 'error'; readonly rawError: unknown };

/**
 * A failure classification the mock owns. It holds the kind and status code only, never
 * the caller's raw value, so later changes to that value cannot change the outcome.
 */
export interface NormalizedFailure {
  readonly kind: ProviderErrorKind;
  readonly statusCode?: number | undefined;
}

/**
 * A fixture after validation and normalization. Every nested object is frozen and no
 * caller object is referenced. A prompt-keyed set holds this form, so a lookup returns
 * the same answer however the original fixture is changed afterwards.
 */
export type ResolvedMockFixture =
  | {
      readonly outcome: 'success';
      readonly text: string;
      readonly usage: ProviderUsage;
      readonly finishReason?: ProviderFinishReason | undefined;
      readonly streamFailure?:
        { readonly afterChunks: number; readonly failure: NormalizedFailure } | undefined;
    }
  | { readonly outcome: 'error'; readonly failure: NormalizedFailure };

export type ResolvedSuccessMockFixture = Extract<ResolvedMockFixture, { outcome: 'success' }>;

/** The provider name used only while classifying a raw error into its kind. */
const CLASSIFY_PROVIDER = 'mock';

/**
 * Check the runtime shape of a fixture. Throws a `TypeError` for a malformed outcome,
 * text, usage, finish reason or stream failure. Error outcomes are accepted as they
 * are. The caller classifies their `rawError`.
 *
 * The thrown messages name the field only and never echo its value.
 */
export function validateMockFixture(fixture: MockProviderFixture): MockProviderFixture {
  if (typeof fixture !== 'object' || fixture === null) {
    throw new TypeError('mock fixture must be an object');
  }
  if (fixture.outcome === 'error') {
    return fixture;
  }
  if (fixture.outcome !== 'success' || typeof fixture.text !== 'string') {
    throw new TypeError('mock fixture must be a success with text or an error');
  }
  if (!ProviderUsageSchema.safeParse(fixture.usage).success) {
    throw new TypeError('mock fixture usage must be non-negative integer token counts');
  }
  if (
    fixture.finishReason !== undefined &&
    !ProviderFinishReasonSchema.safeParse(fixture.finishReason).success
  ) {
    throw new TypeError("mock fixture finishReason must be 'stop' or 'length'");
  }
  const failure = fixture.streamFailure as unknown;
  if (
    failure !== undefined &&
    (typeof failure !== 'object' ||
      failure === null ||
      !Object.hasOwn(failure, 'afterChunks') ||
      !Object.hasOwn(failure, 'rawError'))
  ) {
    throw new TypeError('mock fixture streamFailure must have afterChunks and rawError');
  }
  return fixture;
}

/**
 * Validate a fixture and return its owned, frozen form. A raw error is classified now,
 * so a caller who changes that object afterwards cannot change the failure kind.
 *
 * `afterChunks` is checked against the number of deltas only when the stream starts,
 * because that number depends on the adapter's `chunkSize`.
 */
export function resolveMockFixture(fixture: MockProviderFixture): ResolvedMockFixture {
  const checked = validateMockFixture(fixture);
  if (checked.outcome === 'error') {
    return Object.freeze({ outcome: 'error', failure: classify(checked.rawError) });
  }
  const streamFailure =
    checked.streamFailure === undefined
      ? undefined
      : Object.freeze({
          afterChunks: checked.streamFailure.afterChunks,
          failure: classify(checked.streamFailure.rawError),
        });
  return Object.freeze({
    outcome: 'success',
    text: checked.text,
    usage: Object.freeze({
      inputTokens: checked.usage.inputTokens,
      outputTokens: checked.usage.outputTokens,
    }),
    finishReason: checked.finishReason,
    streamFailure,
  });
}

/** Build the error a resolved failure throws, under the adapter's provider name. */
export function failureError(provider: string, failure: NormalizedFailure): ProviderError {
  return new ProviderError(
    failure.statusCode === undefined
      ? { kind: failure.kind, provider }
      : { kind: failure.kind, provider, statusCode: failure.statusCode },
  );
}

function classify(rawError: unknown): NormalizedFailure {
  const error = normalizeProviderError(CLASSIFY_PROVIDER, rawError);
  return Object.freeze(
    error.statusCode === undefined
      ? { kind: error.kind }
      : { kind: error.kind, statusCode: error.statusCode },
  );
}
