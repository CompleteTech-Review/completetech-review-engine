import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  ProviderError,
  type ProviderCapabilities,
  type ProviderErrorKind,
  type ProviderRequest,
  type ProviderStreamEvent,
} from '@ctr/core';
import {
  definePromptFixtures,
  MissingPromptFixtureError,
  MockProviderAdapter,
  type MockProviderFixture,
} from '../src/index.js';

/**
 * Offline contract for `MockProviderAdapter`, run against both of its response sources.
 *
 * `respond` is a caller function and `fixtures` is a prompt-keyed set. Each one gives one
 * answer to one request. This file states the port behaviour that must hold for either
 * source, and each case runs once per source. It proves the offline mock's contract only.
 * It is not evidence about any vendor adapter, a live provider or a persisted registry.
 *
 * What each source can show differs, and the assertions are chosen to match:
 * - `respond`: the responder count shows whether the source was consulted at all.
 * - `fixtures`: there is no count. A rejection that is a `ProviderError` and not a
 *   `MissingPromptFixtureError` shows the name check answered before the lookup. A lookup
 *   that ran would have missed, because the set holds only the valid name.
 */

export type OfflineMode = 'respond' | 'fixtures';

export interface OfflineSetup {
  /** The valid request that the fixture answers. Fixtures mode keys the set on it. */
  readonly keyedRequest: ProviderRequest<unknown>;
  readonly fixture: MockProviderFixture;
  readonly capabilities?: Partial<ProviderCapabilities>;
  readonly chunkSize?: number;
}

export interface OfflineAdapter {
  readonly adapter: MockProviderAdapter;
  /** Responder calls so far. Undefined in fixtures mode, where there is no responder. */
  readonly responderCalls: (() => number) | undefined;
}

/** Build an offline adapter that answers `keyedRequest` with `fixture`, in the given mode. */
export function offlineAdapter(mode: OfflineMode, setup: OfflineSetup): OfflineAdapter {
  const options = {
    ...(setup.capabilities === undefined ? {} : { capabilities: setup.capabilities }),
    ...(setup.chunkSize === undefined ? {} : { chunkSize: setup.chunkSize }),
  };
  if (mode === 'fixtures') {
    const fixtures = definePromptFixtures([
      { request: setup.keyedRequest, fixture: setup.fixture },
    ]);
    return {
      adapter: new MockProviderAdapter({ ...options, fixtures }),
      responderCalls: undefined,
    };
  }
  let calls = 0;
  const respond = (): MockProviderFixture => {
    calls += 1;
    return setup.fixture;
  };
  return {
    adapter: new MockProviderAdapter({ ...options, respond }),
    responderCalls: () => calls,
  };
}

/** Assert the responder did not run. Only meaningful in respond mode, so it is skipped otherwise. */
export function expectNoResponderCall(source: OfflineAdapter): void {
  if (source.responderCalls !== undefined) expect(source.responderCalls()).toBe(0);
}

/**
 * Assert a request was rejected before the source answered. The error is the kind given,
 * it is a `ProviderError`, and it is not a `MissingPromptFixtureError`.
 */
export function expectRejectedBeforeSource(
  source: OfflineAdapter,
  error: unknown,
  kind: ProviderErrorKind,
): void {
  expect(error).toBeInstanceOf(ProviderError);
  expect(error).not.toBeInstanceOf(MissingPromptFixtureError);
  expect((error as ProviderError).kind).toBe(kind);
  expectNoResponderCall(source);
}

/**
 * A request whose `structuredOutput` getter returns the given names in order, then repeats
 * the last one. `reads()` counts getter calls. It models a caller object that changes
 * between reads.
 */
export function requestReadingNames(
  names: readonly unknown[],
  options: { readonly base?: ProviderRequest<unknown>; readonly schema?: z.ZodType } = {},
): { request: ProviderRequest<unknown>; reads: () => number } {
  const base = options.base ?? PLAIN;
  const schema = options.schema ?? DECISION;
  let reads = 0;
  const shell = { model: base.model, messages: base.messages };
  Object.defineProperty(shell, 'structuredOutput', {
    enumerable: true,
    get() {
      const name = names[Math.min(reads, names.length - 1)];
      reads += 1;
      return { name, schema };
    },
  });
  return { request: shell as ProviderRequest<unknown>, reads: () => reads };
}

/**
 * Drain a stream, returning the events seen and the error it threw, if any. `onEvent`
 * runs after each event, so a test can abort between deltas.
 */
export async function collectStream(
  events: AsyncIterable<ProviderStreamEvent>,
  onEvent?: (event: ProviderStreamEvent) => void,
): Promise<{ events: ProviderStreamEvent[]; error: unknown }> {
  const collected: ProviderStreamEvent[] = [];
  try {
    for await (const event of events) {
      collected.push(event);
      onEvent?.(event);
    }
  } catch (error) {
    return { events: collected, error };
  }
  return { events: collected, error: undefined };
}

const DECISION = z.object({ decision: z.enum(['approve', 'block']) });
const MESSAGES = [{ role: 'user' as const, content: 'Is this change safe?' }];
const PLAIN: ProviderRequest<unknown> = { model: 'review-small', messages: MESSAGES };
const STRUCTURED: ProviderRequest<unknown> = {
  ...PLAIN,
  structuredOutput: { name: 'verdict', schema: DECISION },
};
const USAGE = { inputTokens: 12, outputTokens: 4 };
const SENTINEL = 'SENTINEL-OFFLINE-CONTRACT-TEXT';

/** Each case states the port behaviour once. `registerOfflineContract` runs it per mode. */
export function registerOfflineContract(mode: OfflineMode): void {
  const label = `offline adapter contract (${mode} mode)`;

  it.each<[string, unknown]>([
    ['a missing name', { schema: DECISION }],
    ['an empty name', { name: '', schema: DECISION }],
    ['a non-string name', { name: 42, schema: DECISION }],
    ['a null name', { name: null, schema: DECISION }],
    ['a null structured output', null],
  ])(`${label}: rejects %s before the source answers`, async (_case, structuredOutput) => {
    const source = offlineAdapter(mode, {
      keyedRequest: STRUCTURED,
      fixture: { outcome: 'success', text: '{"decision":"approve"}', usage: USAGE },
    });
    const request = { ...PLAIN, structuredOutput } as unknown as ProviderRequest<unknown>;

    const error = await source.adapter.invoke(request).catch((caught: unknown) => caught);

    expectRejectedBeforeSource(source, error, 'invalid_request');
  });

  it(`${label}: checks and uses one read of a structured output that changes between reads`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: STRUCTURED,
      fixture: { outcome: 'success', text: '{"decision":"approve"}', usage: USAGE },
    });
    const { request, reads } = requestReadingNames(['verdict', '']);

    await expect(source.adapter.invoke(request)).resolves.toMatchObject({
      output: { decision: 'approve' },
    });
    expect(reads()).toBe(1);
  });

  it(`${label}: rejects a structured output whose first read is empty, whatever later reads say`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: STRUCTURED,
      fixture: { outcome: 'success', text: '{"decision":"approve"}', usage: USAGE },
    });
    const { request, reads } = requestReadingNames(['', 'verdict']);

    const error = await source.adapter.invoke(request).catch((caught: unknown) => caught);

    expectRejectedBeforeSource(source, error, 'invalid_request');
    expect(reads()).toBe(1);
  });

  it(`${label}: returns text, usage and finish reason for a plain invocation`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: {
        outcome: 'success',
        text: 'No blocking issues.',
        usage: USAGE,
        finishReason: 'length',
      },
    });

    await expect(adapter.invoke(PLAIN)).resolves.toEqual({
      provider: 'mock',
      model: 'review-small',
      text: 'No blocking issues.',
      output: undefined,
      finishReason: 'length',
      usage: USAGE,
    });
  });

  it(`${label}: validates structured output against the requested schema`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: STRUCTURED,
      fixture: { outcome: 'success', text: '{"decision":"block"}', usage: USAGE },
    });

    const response = await adapter.invoke(STRUCTURED);

    expect(response.text).toBe('{"decision":"block"}');
    expect(response.output).toEqual({ decision: 'block' });
    expect(response.usage).toEqual(USAGE);
  });

  it(`${label}: answers a structured request that carries an output limit`, async () => {
    const limited: ProviderRequest<unknown> = { ...STRUCTURED, maxOutputTokens: 64 };
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: limited,
      fixture: { outcome: 'success', text: '{"decision":"approve"}', usage: USAGE },
    });

    const response = await adapter.invoke(limited);

    expect(response.output).toEqual({ decision: 'approve' });
    expect(response.usage).toEqual(USAGE);
  });

  it(`${label}: reports output_invalid for a schema mismatch without echoing text`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: STRUCTURED,
      fixture: {
        outcome: 'success',
        text: `{"decision":"${SENTINEL}"}`,
        usage: USAGE,
      },
    });

    const error = await adapter.invoke(STRUCTURED).catch((caught: unknown) => caught);

    expect((error as ProviderError).kind).toBe('output_invalid');
    expect((error as ProviderError).message).not.toContain(SENTINEL);
    expect(JSON.stringify(error)).not.toContain(SENTINEL);
  });

  it(`${label}: rejects structured output before any work when the adapter lacks it`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: STRUCTURED,
      fixture: { outcome: 'success', text: '{"decision":"approve"}', usage: USAGE },
      capabilities: { structuredOutput: false },
    });

    const error = await source.adapter.invoke(STRUCTURED).catch((caught: unknown) => caught);

    expectRejectedBeforeSource(source, error, 'invalid_request');
  });

  it(`${label}: rejects a malformed request before the source answers`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: { outcome: 'success', text: 'ok', usage: USAGE },
    });

    const error = await source.adapter
      .invoke({ ...PLAIN, messages: [] })
      .catch((caught: unknown) => caught);

    expectRejectedBeforeSource(source, error, 'invalid_request');
  });

  it(`${label}: normalizes a provider failure and keeps raw text out of the error`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: {
        outcome: 'error',
        rawError: { status: 429, message: `quota for ${SENTINEL}` },
      },
    });

    const error = await adapter.invoke(PLAIN).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe('rate_limited');
    expect((error as ProviderError).retryable).toBe(true);
    expect((error as ProviderError).statusCode).toBe(429);
    expect(JSON.stringify(error)).not.toContain(SENTINEL);
  });

  it(`${label}: refuses an invocation whose signal is already aborted`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: { outcome: 'success', text: 'ok', usage: USAGE },
    });
    const controller = new AbortController();
    controller.abort();

    const error = await source.adapter
      .invoke(PLAIN, { signal: controller.signal })
      .catch((caught: unknown) => caught);

    expect((error as ProviderError).kind).toBe('cancelled');
    expectNoResponderCall(source);
  });

  it(`${label}: streams ordered Unicode deltas, then completes exactly once`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: { outcome: 'success', text: 'a😀bé', usage: USAGE },
      chunkSize: 2,
    });

    const { events, error } = await collectStream(adapter.stream(PLAIN));

    expect(error).toBeUndefined();
    expect(events).toEqual([
      { type: 'text_delta', text: 'a😀' },
      { type: 'text_delta', text: 'bé' },
      { type: 'completed', finishReason: 'stop', usage: USAGE },
    ]);
    const completed = events.filter((event) => event.type === 'completed');
    expect(completed).toHaveLength(1);
    expect(events.at(-1)).toBe(completed[0]);
  });

  it(`${label}: stops at a scripted failure with no completed event`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: {
        outcome: 'success',
        text: 'abcdefgh',
        usage: USAGE,
        streamFailure: { afterChunks: 1, rawError: { status: 503, message: SENTINEL } },
      },
      chunkSize: 4,
    });

    const { events, error } = await collectStream(adapter.stream(PLAIN));

    expect(events).toEqual([{ type: 'text_delta', text: 'abcd' }]);
    expect((error as ProviderError).kind).toBe('unavailable');
    expect((error as ProviderError).retryable).toBe(true);
    expect(JSON.stringify(error)).not.toContain(SENTINEL);
    expect(events.some((event) => event.type === 'completed')).toBe(false);
  });

  it(`${label}: fails a stream before its first delta when the failure is at zero`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: {
        outcome: 'success',
        text: 'abcdefgh',
        usage: USAGE,
        streamFailure: { afterChunks: 0, rawError: { status: 503 } },
      },
      chunkSize: 4,
    });

    const { events, error } = await collectStream(adapter.stream(PLAIN));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('unavailable');
  });

  it(`${label}: normalizes an error fixture before any stream event`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: { outcome: 'error', rawError: { status: 401, message: SENTINEL } },
    });

    const { events, error } = await collectStream(adapter.stream(PLAIN));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('authentication');
    expect(JSON.stringify(error)).not.toContain(SENTINEL);
  });

  it(`${label}: stops with cancelled between deltas and emits no completed event`, async () => {
    const { adapter } = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: { outcome: 'success', text: 'abcdefgh', usage: USAGE },
      chunkSize: 4,
    });
    const controller = new AbortController();

    // Abort after the first delta. The next iteration step must observe the signal.
    const { events, error } = await collectStream(
      adapter.stream(PLAIN, { signal: controller.signal }),
      () => controller.abort(),
    );

    expect(events).toEqual([{ type: 'text_delta', text: 'abcd' }]);
    expect((error as ProviderError).kind).toBe('cancelled');
  });

  it(`${label}: refuses a stream whose signal is already aborted`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: { outcome: 'success', text: 'ok', usage: USAGE },
    });
    const controller = new AbortController();
    controller.abort();

    const { events, error } = await collectStream(
      source.adapter.stream(PLAIN, { signal: controller.signal }),
    );

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('cancelled');
    expectNoResponderCall(source);
  });

  it(`${label}: rejects every stream when the adapter does not stream`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: PLAIN,
      fixture: { outcome: 'success', text: 'ok', usage: USAGE },
      capabilities: { streaming: false },
    });

    const { events, error } = await collectStream(source.adapter.stream(PLAIN));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('invalid_request');
    expectNoResponderCall(source);
  });

  it(`${label}: rejects a stream that carries structured output`, async () => {
    const source = offlineAdapter(mode, {
      keyedRequest: STRUCTURED,
      fixture: { outcome: 'success', text: '{"decision":"approve"}', usage: USAGE },
    });

    const { events, error } = await collectStream(source.adapter.stream(STRUCTURED));

    expect(events).toEqual([]);
    expect((error as ProviderError).kind).toBe('invalid_request');
    expectNoResponderCall(source);
  });
}
