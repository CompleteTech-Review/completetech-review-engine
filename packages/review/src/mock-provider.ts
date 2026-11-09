import {
  ProviderError,
  ProviderFinishReasonSchema,
  ProviderUsageSchema,
  normalizeProviderError,
  parseStructuredOutput,
  validateProviderRequest,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderCapabilities,
  type ProviderFinishReason,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
  type ProviderStreamRequest,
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

type SuccessMockFixture = Extract<MockProviderFixture, { outcome: 'success' }>;

export interface MockProviderOptions {
  readonly provider?: string;
  /** Defaults to streaming and structured output both enabled. */
  readonly capabilities?: Partial<ProviderCapabilities>;
  /** Characters per streamed delta, counted in code points. Defaults to 16. */
  readonly chunkSize?: number;
  readonly respond: (request: ProviderRequest<unknown>) => MockProviderFixture;
}

const DEFAULT_CHUNK_SIZE = 16;

/**
 * Deterministic in-memory provider adapter that implements the core port.
 *
 * It makes no network calls and reads no credentials. Responses come only from the
 * `respond` function supplied by the caller. Prompt-hash keyed fixture sets are a
 * separate follow-up, not part of this adapter.
 *
 * Request validation runs before `respond` is called, for both invoke and stream, so
 * a rejected request never reaches the fixture.
 */
export class MockProviderAdapter implements ProviderAdapter {
  readonly provider: string;
  readonly capabilities: ProviderCapabilities;
  private readonly respond: MockProviderOptions['respond'];
  private readonly chunkSize: number;

  constructor(options: MockProviderOptions) {
    const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
    if (!Number.isInteger(chunkSize) || chunkSize < 1) {
      throw new RangeError('chunkSize must be a positive integer');
    }
    this.provider = options.provider ?? 'mock';
    this.capabilities = Object.freeze({
      streaming: true,
      structuredOutput: true,
      ...options.capabilities,
    });
    this.respond = options.respond;
    this.chunkSize = chunkSize;
  }

  async invoke<T = never>(
    request: ProviderRequest<T>,
    options?: ProviderCallOptions,
  ): Promise<ProviderResponse<T>> {
    throwIfAborted(this.provider, options?.signal);
    validateProviderRequest(this.provider, this.capabilities, request, 'invoke');
    const fixture = this.resolve(request);

    const output =
      request.structuredOutput === undefined
        ? undefined
        : await parseStructuredOutput(this.provider, request.structuredOutput.schema, fixture.text);

    return {
      provider: this.provider,
      model: request.model,
      text: fixture.text,
      output,
      finishReason: fixture.finishReason ?? 'stop',
      usage: fixture.usage,
    };
  }

  async *stream(
    request: ProviderStreamRequest,
    options?: ProviderCallOptions,
  ): AsyncGenerator<ProviderStreamEvent> {
    throwIfAborted(this.provider, options?.signal);
    validateProviderRequest(this.provider, this.capabilities, request, 'stream');
    const fixture = this.resolve(request);
    const chunks = splitIntoChunks(fixture.text, this.chunkSize);

    const failure = fixture.streamFailure;
    if (
      failure !== undefined &&
      (!Number.isInteger(failure.afterChunks) ||
        failure.afterChunks < 0 ||
        failure.afterChunks > chunks.length)
    ) {
      throw new RangeError(
        `streamFailure.afterChunks must be an integer from 0 to ${chunks.length}`,
      );
    }

    for (let index = 0; index <= chunks.length; index += 1) {
      if (failure !== undefined && failure.afterChunks === index) {
        throw normalizeProviderError(this.provider, failure.rawError);
      }
      throwIfAborted(this.provider, options?.signal);
      const chunk = chunks[index];
      if (chunk !== undefined) {
        yield { type: 'text_delta', text: chunk };
      }
    }

    yield {
      type: 'completed',
      finishReason: fixture.finishReason ?? 'stop',
      usage: fixture.usage,
    };
  }

  private resolve(request: ProviderRequest<unknown>): SuccessMockFixture {
    let fixture: MockProviderFixture;
    try {
      fixture = this.respond(request);
    } catch (error) {
      throw normalizeProviderError(this.provider, error);
    }
    if (fixture.outcome === 'error') {
      throw normalizeProviderError(this.provider, fixture.rawError);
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
}

function throwIfAborted(provider: string, signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new ProviderError({ kind: 'cancelled', provider });
  }
}

function splitIntoChunks(text: string, size: number): string[] {
  const codePoints = Array.from(text);
  const chunks: string[] = [];
  for (let start = 0; start < codePoints.length; start += size) {
    chunks.push(codePoints.slice(start, start + size).join(''));
  }
  return chunks;
}
