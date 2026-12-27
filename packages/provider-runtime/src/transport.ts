import { ProviderError, type ProviderCallOptions } from '@ctr/core';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import type { LookupFunction, Socket } from 'node:net';
import { createRequire } from 'node:module';
import { types } from 'node:util';
import type * as Undici from 'undici';
import { nativeAnthropicError } from './native-errors.js';

// Undici adopts a preinstalled dispatcher, including Node's environment proxy or
// Node's built-in default Agent (initialized during Node 24 ESM linking whenever
// any module imports node:http). Allow tracked direct dispatch only when both
// global dispatcher slots hold the exact unmodified default Agent captured at load.
const dispatcherKeys = [
  Symbol.for('undici.globalDispatcher.1'),
  Symbol.for('undici.globalDispatcher.2'),
] as const;
const DEFAULT_FACTORY_SOURCE =
  /^function defaultFactory\s*\(\s*origin,\s*opts\s*\)\s*\{\s*return opts && opts\.connections === 1\s*\?\s*new Client\(origin,\s*opts\)\s*:\s*new Pool\(origin,\s*opts\);?\s*\}$/u;

const initialDispatchers = dispatcherKeys.map((key) => Reflect.get(globalThis, key));
const { Agent, buildConnector, getGlobalDispatcher } = createRequire(import.meta.url)(
  'undici',
) as typeof Undici;

const npmDefaultFactory: unknown = (() => {
  const sample = new Agent();
  const key = Object.getOwnPropertySymbols(sample).find(
    (symbol) => symbol.description === 'factory',
  );
  return key ? Object.getOwnPropertyDescriptor(sample, key)?.value : undefined;
})();

function isDefaultDirectAgent(candidate: unknown): boolean {
  if (!candidate || typeof candidate !== 'object' || types.isProxy(candidate)) return false;
  const agentProto: unknown = Object.getPrototypeOf(candidate);
  if (!agentProto || typeof agentProto !== 'object') return false;
  const baseProto: unknown = Object.getPrototypeOf(agentProto);
  if (!baseProto || typeof baseProto !== 'object') return false;
  const dispatcherProto: unknown = Object.getPrototypeOf(baseProto);
  if (!dispatcherProto || typeof dispatcherProto !== 'object') return false;
  if (Object.getPrototypeOf(dispatcherProto) !== EventEmitter.prototype) return false;

  const agentCtor: unknown = Object.getOwnPropertyDescriptor(agentProto, 'constructor')?.value;
  const baseCtor: unknown = Object.getOwnPropertyDescriptor(baseProto, 'constructor')?.value;
  const dispatcherCtor: unknown = Object.getOwnPropertyDescriptor(
    dispatcherProto,
    'constructor',
  )?.value;
  if (
    typeof agentCtor !== 'function' ||
    agentCtor.name !== 'Agent' ||
    typeof baseCtor !== 'function' ||
    baseCtor.name !== 'DispatcherBase' ||
    typeof dispatcherCtor !== 'function' ||
    dispatcherCtor.name !== 'Dispatcher' ||
    Reflect.get(candidate, 'constructor') !== agentCtor
  ) {
    return false;
  }

  const ownNames = Object.getOwnPropertyNames(candidate);
  if (
    ownNames.some(
      (name) => name !== '_events' && name !== '_eventsCount' && name !== '_maxListeners',
    )
  ) {
    return false;
  }

  const protoDispatch: unknown = Object.getOwnPropertyDescriptor(baseProto, 'dispatch')?.value;
  if (
    typeof protoDispatch !== 'function' ||
    Object.hasOwn(agentProto, 'dispatch') ||
    Reflect.get(candidate, 'dispatch') !== protoDispatch
  ) {
    return false;
  }
  const agentDispatchSym = Object.getOwnPropertySymbols(agentProto).find(
    (symbol) => symbol.description === 'dispatch',
  );
  if (
    !agentDispatchSym ||
    Object.hasOwn(candidate, agentDispatchSym) ||
    typeof Object.getOwnPropertyDescriptor(agentProto, agentDispatchSym)?.value !== 'function'
  ) {
    return false;
  }

  if (Reflect.get(candidate, 'closed') !== false || Reflect.get(candidate, 'destroyed') !== false) {
    return false;
  }

  const symbols = Object.getOwnPropertySymbols(candidate);
  const uniqueSymbol = (description: string): symbol | undefined => {
    const matches = symbols.filter((symbol) => symbol.description === description);
    return matches.length === 1 ? matches[0] : undefined;
  };

  const optionsKey = uniqueSymbol('options');
  if (!optionsKey) return false;
  const options: unknown = Object.getOwnPropertyDescriptor(candidate, optionsKey)?.value;
  if (
    !options ||
    typeof options !== 'object' ||
    types.isProxy(options) ||
    Object.getPrototypeOf(options) !== Object.prototype
  ) {
    return false;
  }
  for (const key of Reflect.ownKeys(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor || !('value' in descriptor)) return false;
    if (key === 'maxOrigins') {
      if (descriptor.value !== Infinity) return false;
    } else if (key === 'connect' || key === 'tls') {
      if (descriptor.value !== undefined) return false;
    } else {
      return false;
    }
  }

  for (const name of ['webSocketOptions', 'eventSourceOptions'] as const) {
    const key = uniqueSymbol(name);
    if (key) {
      const value: unknown = Object.getOwnPropertyDescriptor(candidate, key)?.value;
      if (
        !value ||
        typeof value !== 'object' ||
        types.isProxy(value) ||
        Object.getPrototypeOf(value) !== Object.prototype ||
        Reflect.ownKeys(value).length !== 0
      ) {
        return false;
      }
    }
  }

  const factoryKey = uniqueSymbol('factory');
  if (!factoryKey) return false;
  const factory: unknown = Object.getOwnPropertyDescriptor(candidate, factoryKey)?.value;
  if (typeof factory !== 'function') return false;
  if (candidate instanceof Agent) {
    if (factory !== npmDefaultFactory) return false;
  } else if (
    factory.name !== 'defaultFactory' ||
    factory.length !== 2 ||
    Object.hasOwn(factory, 'toString') ||
    !DEFAULT_FACTORY_SOURCE.test(Function.prototype.toString.call(factory))
  ) {
    return false;
  }

  return true;
}

const directDispatcher: unknown = (() => {
  const candidate =
    initialDispatchers[0] === undefined && initialDispatchers[1] === undefined
      ? getGlobalDispatcher()
      : initialDispatchers[0] === initialDispatchers[1]
        ? initialDispatchers[0]
        : undefined;
  return isDefaultDirectAgent(candidate) ? candidate : undefined;
})();

export const MAX_REQUEST_BYTES = 1_048_576;
export const MAX_RESPONSE_BYTES = 2_097_152;
const MAX_ERROR_BYTES = 8192;
const MAX_EVENT_BYTES = 262_144;

// Nested operations share cleanup ownership without changing ordinary deadlines.
const cleanup = new WeakMap<AbortSignal, Set<Promise<unknown>>>();
export function trackProviderCleanup(signal: AbortSignal): () => Promise<void> {
  const pending = new Set<Promise<unknown>>();
  cleanup.set(signal, pending);
  return async () => {
    while (pending.size) await Promise.allSettled([...pending]);
    cleanup.delete(signal);
  };
}
export function trackOperationCleanup(signal: AbortSignal, work: Promise<unknown>): void {
  const pending = cleanup.get(signal);
  if (!pending) return;
  pending.add(work);
  void work.then(
    () => pending.delete(work),
    () => pending.delete(work),
  );
}

export function failure(
  kind: 'invalid_request' | 'output_invalid',
  provider = 'anthropic',
): ProviderError {
  return new ProviderError({ provider, kind });
}

/** One deadline covers policy admission, headers, body and stream consumption. */
export class Operation {
  readonly controller = new AbortController();
  readonly signal: AbortSignal = this.controller.signal;
  private readonly timer: ReturnType<typeof setTimeout>;
  private readonly onAbort = () => {
    this.controller.abort(new ProviderError({ provider: this.provider, kind: 'cancelled' }));
  };

  constructor(
    private readonly caller: AbortSignal | undefined,
    timeoutMs: number,
    private readonly provider = 'anthropic',
    private readonly trackCompletion?: ProviderCallOptions['trackCompletion'],
  ) {
    const pending = caller && cleanup.get(caller);
    if (pending) cleanup.set(this.signal, pending);
    caller?.addEventListener('abort', this.onAbort, { once: true });
    if (caller?.aborted) this.onAbort();
    this.timer = setTimeout(() => {
      this.controller.abort(new ProviderError({ provider: this.provider, kind: 'timeout' }));
    }, timeoutMs);
  }

  active(): void {
    if (this.signal.aborted) throw this.signal.reason;
  }

  wait<T>(
    start: () => Promise<T>,
    discard?: (value: T) => Promise<unknown> | undefined,
  ): Promise<T> {
    this.active();
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        this.signal.removeEventListener('abort', abort);
        reject(this.signal.reason);
      };
      this.signal.addEventListener('abort', abort, { once: true });
      let pending: Promise<T>;
      try {
        pending = start();
      } catch (error) {
        this.signal.removeEventListener('abort', abort);
        reject(error);
        return;
      }
      // Attach both handlers even if start() synchronously aborted the operation.
      const observed = pending.then(
        (value) => {
          this.signal.removeEventListener('abort', abort);
          if (this.signal.aborted) {
            reject(this.signal.reason);
            // Keep late disposal inside the completion already registered for this wait.
            return discard?.(value);
          } else resolve(value);
        },
        (error: unknown) => {
          this.signal.removeEventListener('abort', abort);
          reject(this.signal.aborted ? this.signal.reason : error);
        },
      );
      this.track(observed);
    });
  }

  fetch(url: string, request: RequestInit): Promise<Response> {
    const init: RequestInit = { ...request, signal: this.signal };
    if (this.trackCompletion) {
      if (
        !directDispatcher ||
        Boolean(Reflect.get(init, 'dispatcher')) ||
        dispatcherKeys.some((key) => Reflect.get(globalThis, key) !== directDispatcher) ||
        !isDefaultDirectAgent(directDispatcher)
      ) {
        return Promise.reject(
          new ProviderError({ provider: this.provider, kind: 'invalid_request' }),
        );
      }
      // Native fetch uses dispatch(), which both versions of Undici support.
      // Node's declarations describe a different version of the full Agent API,
      // and DOM RequestInit omits the Node-only dispatcher option.
      Reflect.set(init, 'dispatcher', trackedDispatcher(this));
    }
    return fetch(url, init);
  }

  cleanup(release: () => Promise<unknown> | undefined): void {
    // Start immediately, even after abort, and leave the result deadline independent.
    const work = (async () => {
      await release();
    })();
    this.track(work);
  }

  private track(work: Promise<unknown>): void {
    // Completion observers receive only a settlement signal. Cleanup failures
    // can contain private transport diagnostics, even after a classified result.
    const completion = work.then(
      () => {},
      () => {},
    );
    trackOperationCleanup(this.signal, completion);
    if (!this.trackCompletion) return;
    try {
      void Promise.resolve(this.trackCompletion(completion)).catch(() => {});
    } catch {
      // An observer failure must not abandon an in-flight request or its cleanup.
    }
  }

  close(): void {
    clearTimeout(this.timer);
    this.caller?.removeEventListener('abort', this.onAbort);
    // Also stop a policy/transport promise which lost a deadline race.
    if (!this.signal.aborted) this.onAbort();
  }
}

function trackedDispatcher(operation: Operation): Undici.Agent {
  const sockets = new Set<Socket>();
  const lookup: LookupFunction = (hostname, options, callback) => {
    operation.cleanup(
      () =>
        new Promise<void>((resolve) => {
          dns.lookup(hostname, options, (error, address, family) => {
            try {
              callback(error, address, family);
            } finally {
              resolve();
            }
          });
        }),
    );
  };
  const connect = buildConnector({ lookup });
  // A dedicated dispatcher owns each tracked request's connection, including
  // sockets Undici has not yet registered because they are still connecting.
  const dispatcher = new Agent({
    connections: 1,
    connect(options, callback) {
      // Undici's connector returns the socket immediately, though its type only
      // exposes the callback that runs once the connection succeeds or fails.
      const socket = connect(options, callback) as unknown as Socket;
      sockets.add(socket);
      operation.cleanup(
        () =>
          new Promise<void>((resolve) => {
            socket.once('close', () => {
              sockets.delete(socket);
              resolve();
            });
          }),
      );
    },
  });
  operation.cleanup(async () => {
    if (!operation.signal.aborted) {
      await new Promise<void>((resolve) => {
        operation.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }
    const closing = dispatcher.destroy();
    for (const socket of sockets) socket.destroy(new Error('Provider operation closed'));
    await closing;
  });
  return dispatcher;
}

export function fetchResponse(
  operation: Operation,
  url: string,
  request: RequestInit,
): Promise<Response> {
  return operation.wait(
    () => operation.fetch(url, request),
    (response) => response.body?.cancel(),
  );
}

export async function post(
  operation: Operation,
  headers: Record<string, string>,
  body: string,
  stream: boolean,
  destination = 'https://api.anthropic.com/v1/messages',
): Promise<Response> {
  const response = await fetchResponse(operation, destination, {
    method: 'POST',
    headers: {
      ...headers,
      'content-type': 'application/json',
      accept: stream ? 'text/event-stream' : 'application/json',
    },
    body,
    redirect: 'error',
  });
  if (response.status !== 200) {
    let code: unknown;
    let details: unknown;
    try {
      const bytes = await readBody(operation, response, MAX_ERROR_BYTES);
      const raw = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)) as {
        error?: { type?: unknown; code?: unknown; details?: unknown };
      };
      code = raw.error?.type ?? raw.error?.code;
      details = raw.error?.details;
    } catch {
      operation.active();
      // Unreadable/oversized diagnostics cannot change a known HTTP status.
    }
    throw nativeAnthropicError(code, response.status, details);
  }
  const expected = stream ? 'text/event-stream' : 'application/json';
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== expected) {
    operation.cleanup(() => response.body?.cancel());
    throw failure('output_invalid');
  }
  return response;
}

export async function readBody(
  operation: Operation,
  response: Response,
  limit = MAX_RESPONSE_BYTES,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) throw failure('output_invalid');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await operation.wait(() => reader.read());
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > limit) throw failure('output_invalid');
      chunks.push(next.value);
    }
    operation.active();
    return Buffer.concat(chunks, bytes);
  } finally {
    operation.cleanup(() => reader.cancel());
    reader.releaseLock();
  }
}

/** Bounded SSE framing, including split CRLF/UTF-8 and multi-line data fields. */
export async function* events(
  operation: Operation,
  response: Response,
): AsyncGenerator<{ event: string; data: unknown }> {
  const reader = response.body?.getReader();
  if (!reader) throw failure('output_invalid');
  const decoder = new TextDecoder('utf8', { fatal: true });
  const decode = (bytes?: Uint8Array, stream = false): string => {
    operation.active();
    try {
      return decoder.decode(bytes, { stream });
    } catch {
      operation.active();
      throw failure('output_invalid');
    }
  };
  let pending = '';
  let event = '';
  let data: string[] = [];
  let eventBytes = 0;
  let totalBytes = 0;
  try {
    while (true) {
      const next = await operation.wait(() => reader.read());
      if (next.done) {
        pending += decode();
      } else {
        totalBytes += next.value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) throw failure('output_invalid');
        pending += decode(next.value, true);
      }
      while (true) {
        const index = pending.search(/[\r\n]/u);
        if (index < 0 || (!next.done && pending[index] === '\r' && index === pending.length - 1))
          break;
        const line = pending.slice(0, index);
        const size = pending[index] === '\r' && pending[index + 1] === '\n' ? 2 : 1;
        pending = pending.slice(index + size);
        eventBytes += Buffer.byteLength(line) + size;
        if (eventBytes > MAX_EVENT_BYTES) throw failure('output_invalid');
        if (line === '') {
          if (data.length) {
            operation.active();
            let parsed: unknown;
            try {
              parsed = JSON.parse(data.join('\n')) as unknown;
            } catch {
              throw failure('output_invalid');
            }
            yield { event: event || 'message', data: parsed };
          }
          event = '';
          data = [];
          eventBytes = 0;
        } else if (!line.startsWith(':')) {
          const colon = line.indexOf(':');
          const field = colon < 0 ? line : line.slice(0, colon);
          const raw = colon < 0 ? '' : line.slice(colon + 1);
          const value = raw.startsWith(' ') ? raw.slice(1) : raw;
          if (field === 'event') event = value;
          if (field === 'data') data.push(value);
        }
      }
      if (eventBytes + Buffer.byteLength(pending) > MAX_EVENT_BYTES)
        throw failure('output_invalid');
      // EOF disambiguates a deferred CR from CRLF, but never supplies a missing
      // blank event delimiter. A genuinely truncated final event still fails.
      if (next.done) {
        if (pending || data.length || event) throw failure('output_invalid');
        return;
      }
    }
  } finally {
    operation.cleanup(() => reader.cancel());
    reader.releaseLock();
  }
}
