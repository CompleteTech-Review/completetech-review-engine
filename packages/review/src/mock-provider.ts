import {
  ProviderError,
  normalizeProviderError,
  parseStructuredOutput,
  validateProviderRequest,
  type ProviderAdapter,
  type ProviderCallOptions,
  type ProviderCapabilities,
  type ProviderRequest,
  type ProviderResponse,
  type ProviderStreamEvent,
  type ProviderStreamRequest,
} from '@ctr/core';
import {
  validateMockFixture,
  type MockProviderFixture,
  type SuccessMockFixture,
} from './mock-fixture.js';
import { promptFixtureKey, type PromptFixtureSet } from './prompt-fixtures.js';

export type { MockProviderFixture } from './mock-fixture.js';

interface MockProviderBaseOptions {
  readonly provider?: string;
  /** Defaults to streaming and structured output both enabled. */
  readonly capabilities?: Partial<ProviderCapabilities>;
  /** Characters per streamed delta, counted in code points. Defaults to 16. */
  readonly chunkSize?: number;
}

/** Scripted by a caller-supplied function. */
export interface MockRespondOptions extends MockProviderBaseOptions {
  readonly respond: (request: ProviderRequest<unknown>) => MockProviderFixture;
  readonly fixtures?: undefined;
}

/** Scripted by a prompt-hash keyed fixture set. See `prompt-fixtures.ts`. */
export interface MockFixtureOptions extends MockProviderBaseOptions {
  readonly fixtures: PromptFixtureSet;
  readonly respond?: undefined;
}

/** Exactly one of `respond` or `fixtures` must be given. */
export type MockProviderOptions = MockRespondOptions | MockFixtureOptions;

type FixtureSource =
  | { readonly kind: 'respond'; readonly respond: MockRespondOptions['respond'] }
  | { readonly kind: 'fixtures'; readonly fixtures: PromptFixtureSet };

const DEFAULT_CHUNK_SIZE = 16;

/**
 * Deterministic in-memory provider adapter that implements the core port.
 *
 * It makes no network calls and reads no credentials. A response comes from one of
 * two sources. `respond` is a caller function, which is the default for one-off tests.
 * `fixtures` is a prompt-hash keyed set, where the same prompt always gets the same
 * fixture and an unknown prompt throws `MissingPromptFixtureError`.
 *
 * Request validation runs before the fixture is consulted, for both invoke and stream,
 * so a rejected request never reaches `respond` or the set.
 */
export class MockProviderAdapter implements ProviderAdapter {
  readonly provider: string;
  readonly capabilities: ProviderCapabilities;
  private readonly source: FixtureSource;
  private readonly chunkSize: number;

  constructor(options: MockProviderOptions) {
    const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
    if (!Number.isInteger(chunkSize) || chunkSize < 1) {
      throw new RangeError('chunkSize must be a positive integer');
    }
    const hasRespond = options.respond !== undefined;
    const hasFixtures = options.fixtures !== undefined;
    if (hasRespond === hasFixtures) {
      throw new TypeError('MockProviderAdapter needs exactly one of respond or fixtures');
    }
    this.provider = options.provider ?? 'mock';
    this.capabilities = Object.freeze({
      streaming: true,
      structuredOutput: true,
      ...options.capabilities,
    });
    this.source =
      options.fixtures !== undefined
        ? { kind: 'fixtures', fixtures: options.fixtures }
        : { kind: 'respond', respond: options.respond! };
    this.chunkSize = chunkSize;
  }

  async invoke<T = never>(
    request: ProviderRequest<T>,
    options?: ProviderCallOptions,
  ): Promise<ProviderResponse<T>> {
    throwIfAborted(this.provider, options?.signal);
    const schema = validateProviderRequest(this.provider, this.capabilities, request, 'invoke');
    const fixture = this.resolve(request);

    const output =
      schema === undefined
        ? undefined
        : await parseStructuredOutput(this.provider, schema, fixture.text);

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
    const fixture = this.lookup(request);
    const checked = validateMockFixture(fixture);
    if (checked.outcome === 'error') {
      throw normalizeProviderError(this.provider, checked.rawError);
    }
    return checked;
  }

  /**
   * A `respond` failure is normalized, because the caller's hook stands in for a
   * vendor call. A missing fixture is not: it is a test-authoring error and must
   * surface as itself.
   */
  private lookup(request: ProviderRequest<unknown>): MockProviderFixture {
    if (this.source.kind === 'fixtures') {
      return this.source.fixtures.lookup(promptFixtureKey(request));
    }
    try {
      return this.source.respond(request);
    } catch (error) {
      throw normalizeProviderError(this.provider, error);
    }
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
