import {
  ProviderError,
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
 */
export type MockProviderFixture =
  | {
      readonly outcome: 'success';
      readonly text: string;
      readonly usage: ProviderUsage;
      readonly finishReason?: ProviderFinishReason;
      /** Fail the stream after this many `text_delta` events have been yielded. */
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
    validateProviderRequest(this.provider, this.capabilities, request);
    const fixture = this.resolve(request);

    const output =
      request.structuredOutput === undefined
        ? undefined
        : parseStructuredOutput(this.provider, request.structuredOutput.schema, fixture.text);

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
    validateProviderRequest(this.provider, this.capabilities, request);
    const fixture = this.resolve(request);
    const chunks = splitIntoChunks(fixture.text, this.chunkSize);

    for (let index = 0; index <= chunks.length; index += 1) {
      if (fixture.streamFailure?.afterChunks === index) {
        throw normalizeProviderError(this.provider, fixture.streamFailure.rawError);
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
