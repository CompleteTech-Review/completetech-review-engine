import {
  ProviderFinishReasonSchema,
  ProviderUsageSchema,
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

export type SuccessMockFixture = Extract<MockProviderFixture, { outcome: 'success' }>;

/**
 * Check the runtime shape of a fixture and return it unchanged. Throws a `TypeError`
 * for a malformed outcome, text, usage or finish reason. Error outcomes are returned
 * as they are; the caller normalizes their `rawError`.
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
  return fixture;
}
