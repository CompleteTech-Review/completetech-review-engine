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
// global dispatcher slots hold the exact unmodified default Agent captured at
// load and its prototype dispatch methods match a trusted baseline.
const dispatcherKeys = [
  Symbol.for('undici.globalDispatcher.1'),
  Symbol.for('undici.globalDispatcher.2'),
] as const;

const functionToString = Function.prototype.toString;

function canonicalizeSource(source: string): string {
  return source
    .replaceAll('"', "'")
    .replaceAll(';', '')
    .replace(/\s+/gu, ' ')
    .replace(/\s*\(/gu, '(')
    .replace(/\)\s*\./gu, ').')
    .trim();
}

const TRUSTED_DEFAULT_FACTORY_SOURCES = new Set(
  [
    `function defaultFactory(origin, opts) {
      return opts && opts.connections === 1 ? new Client(origin, opts) : new Pool(origin, opts);
    }`,
  ].map(canonicalizeSource),
);

const TRUSTED_BASE_DISPATCH_SOURCES = new Set(
  [
    `dispatch(opts, handler) {
      if (!handler || typeof handler !== 'object') {
        throw new InvalidArgumentError('handler must be an object');
      }
      handler = UnwrapHandler.unwrap(handler);
      try {
        if (!opts || typeof opts !== 'object') {
          throw new InvalidArgumentError('opts must be an object.');
        }
        if (this[kDestroyed] || this[kOnDestroyed]) {
          throw new ClientDestroyedError();
        }
        if (this[kClosed]) {
          throw new ClientClosedError();
        }
        return this[kDispatch](opts, handler);
      } catch (err) {
        if (typeof handler.onError !== 'function') {
          throw err;
        }
        handler.onError(err);
        return false;
      }
    }`,
  ].map(canonicalizeSource),
);

const TRUSTED_AGENT_DISPATCH_SOURCES = new Set(
  [
    `[kDispatch](opts, handler) {
      let key;
      if (opts.origin && (typeof opts.origin === 'string' || opts.origin instanceof URL)) {
        key = String(opts.origin);
      } else {
        throw new InvalidArgumentError('opts.origin must be a non-empty string or URL.');
      }
      if (this[kOrigins].size >= this[kOptions].maxOrigins && !this[kOrigins].has(key)) {
        throw new MaxOriginsReachedError();
      }
      const result = this[kClients].get(key);
      let dispatcher = result && result.dispatcher;
      if (!dispatcher) {
        const closeClientIfUnused = (connected) => {
          const result = this[kClients].get(key);
          if (result) {
            if (connected) result.count -= 1;
            if (result.count <= 0) {
              this[kClients].delete(key);
              if (!result.dispatcher.destroyed) {
                result.dispatcher.close();
              }
            }
            this[kOrigins].delete(key);
          }
        };
        dispatcher = this[kFactory](opts.origin, this[kOptions])
          .on('drain', this[kOnDrain])
          .on('connect', (origin, targets) => {
            const result = this[kClients].get(key);
            if (result) {
              result.count += 1;
            }
            this[kOnConnect](origin, targets);
          })
          .on('disconnect', (origin, targets, err) => {
            closeClientIfUnused(true);
            this[kOnDisconnect](origin, targets, err);
          })
          .on('connectionError', (origin, targets, err) => {
            closeClientIfUnused(false);
            this[kOnConnectionError](origin, targets, err);
          });
        this[kClients].set(key, { count: 0, dispatcher });
        this[kOrigins].add(key);
      }
      return dispatcher.dispatch(opts, handler);
    }`,
    `[kDispatch](opts, handler) {
      let key;
      if (opts.origin && (typeof opts.origin === 'string' || opts.origin instanceof URL)) {
        key = String(opts.origin);
      } else {
        throw new InvalidArgumentError('opts.origin must be a non-empty string or URL.');
      }
      if (this[kOrigins].size >= this[kOptions].maxOrigins && !this[kOrigins].has(key)) {
        throw new MaxOriginsReachedError();
      }
      const result = this[kClients].get(key);
      let dispatcher = result && result.dispatcher;
      if (!dispatcher) {
        const closeClientIfUnused = /* @__PURE__ */ __name((connected) => {
          const result2 = this[kClients].get(key);
          if (result2) {
            if (connected) result2.count -= 1;
            if (result2.count <= 0) {
              this[kClients].delete(key);
              if (!result2.dispatcher.destroyed) {
                result2.dispatcher.close();
              }
            }
            this[kOrigins].delete(key);
          }
        }, 'closeClientIfUnused');
        dispatcher = this[kFactory](opts.origin, this[kOptions])
          .on('drain', this[kOnDrain])
          .on('connect', (origin, targets) => {
            const result2 = this[kClients].get(key);
            if (result2) {
              result2.count += 1;
            }
            this[kOnConnect](origin, targets);
          })
          .on('disconnect', (origin, targets, err) => {
            closeClientIfUnused(true);
            this[kOnDisconnect](origin, targets, err);
          })
          .on('connectionError', (origin, targets, err) => {
            closeClientIfUnused(false);
            this[kOnConnectionError](origin, targets, err);
          });
        this[kClients].set(key, { count: 0, dispatcher });
        this[kOrigins].add(key);
      }
      return dispatcher.dispatch(opts, handler);
    }`,
  ].map(canonicalizeSource),
);

interface DirectDispatcherBaseline {
  readonly dispatcher: object;
  readonly agentProto: object;
  readonly baseProto: object;
  readonly baseDispatch: unknown;
  readonly agentDispatchSym: symbol;
  readonly agentDispatch: unknown;
  readonly factorySym: symbol;
  readonly factory: unknown;
}

function uniqueOwnSymbol(target: object, description: string): symbol | undefined {
  const matches = Object.getOwnPropertySymbols(target).filter(
    (symbol) => symbol.description === description,
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function isTrustedFunction(
  fn: unknown,
  expectedName: string,
  expectedLength: number,
  trustedSources: ReadonlySet<string>,
): boolean {
  if (
    typeof fn !== 'function' ||
    types.isProxy(fn) ||
    Object.getPrototypeOf(fn) !== Function.prototype ||
    Object.hasOwn(fn, 'toString') ||
    fn.name !== expectedName ||
    fn.length !== expectedLength
  ) {
    return false;
  }
  try {
    return trustedSources.has(canonicalizeSource(functionToString.call(fn)));
  } catch {
    return false;
  }
}

const initialDispatchers = dispatcherKeys.map((key) => Reflect.get(globalThis, key));
const { Agent, buildConnector, getGlobalDispatcher } = createRequire(import.meta.url)(
  'undici',
) as typeof Undici;

const npmDefaultFactory: unknown = (() => {
  const sample = new Agent();
  const key = uniqueOwnSymbol(sample, 'factory');
  if (!key) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(sample, key);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
})();

function inspectDefaultDirectAgent(
  candidate: unknown,
  baseline?: DirectDispatcherBaseline,
): DirectDispatcherBaseline | undefined {
  if (!candidate || typeof candidate !== 'object' || types.isProxy(candidate)) return undefined;
  const agentProto: unknown = Object.getPrototypeOf(candidate);
  if (!agentProto || typeof agentProto !== 'object' || types.isProxy(agentProto)) return undefined;
  const baseProto: unknown = Object.getPrototypeOf(agentProto);
  if (!baseProto || typeof baseProto !== 'object' || types.isProxy(baseProto)) return undefined;
  const dispatcherProto: unknown = Object.getPrototypeOf(baseProto);
  if (!dispatcherProto || typeof dispatcherProto !== 'object' || types.isProxy(dispatcherProto)) {
    return undefined;
  }
  if (Object.getPrototypeOf(dispatcherProto) !== EventEmitter.prototype) return undefined;
  if (baseline && (agentProto !== baseline.agentProto || baseProto !== baseline.baseProto)) {
    return undefined;
  }

  const agentCtorDesc = Object.getOwnPropertyDescriptor(agentProto, 'constructor');
  const baseCtorDesc = Object.getOwnPropertyDescriptor(baseProto, 'constructor');
  const dispatcherCtorDesc = Object.getOwnPropertyDescriptor(dispatcherProto, 'constructor');
  const agentCtor: unknown =
    agentCtorDesc && 'value' in agentCtorDesc ? agentCtorDesc.value : undefined;
  const baseCtor: unknown =
    baseCtorDesc && 'value' in baseCtorDesc ? baseCtorDesc.value : undefined;
  const dispatcherCtor: unknown =
    dispatcherCtorDesc && 'value' in dispatcherCtorDesc ? dispatcherCtorDesc.value : undefined;
  if (
    typeof agentCtor !== 'function' ||
    agentCtor.name !== 'Agent' ||
    typeof baseCtor !== 'function' ||
    baseCtor.name !== 'DispatcherBase' ||
    typeof dispatcherCtor !== 'function' ||
    dispatcherCtor.name !== 'Dispatcher' ||
    Reflect.get(candidate, 'constructor') !== agentCtor
  ) {
    return undefined;
  }

  const ownNames = Object.getOwnPropertyNames(candidate);
  if (
    ownNames.some(
      (name) => name !== '_events' && name !== '_eventsCount' && name !== '_maxListeners',
    )
  ) {
    return undefined;
  }

  if (Object.hasOwn(agentProto, 'dispatch')) return undefined;
  const baseDispatchDesc = Object.getOwnPropertyDescriptor(baseProto, 'dispatch');
  if (!baseDispatchDesc || !('value' in baseDispatchDesc)) return undefined;
  const baseDispatch: unknown = baseDispatchDesc.value;
  if (
    !isTrustedFunction(baseDispatch, 'dispatch', 2, TRUSTED_BASE_DISPATCH_SOURCES) ||
    (baseline && baseDispatch !== baseline.baseDispatch) ||
    Reflect.get(candidate, 'dispatch') !== baseDispatch
  ) {
    return undefined;
  }

  const agentDispatchSym = uniqueOwnSymbol(agentProto, 'dispatch');
  if (!agentDispatchSym) return undefined;
  if (baseline && agentDispatchSym !== baseline.agentDispatchSym) return undefined;
  if (
    Object.hasOwn(candidate, agentDispatchSym) ||
    Object.getOwnPropertySymbols(candidate).some((symbol) => symbol.description === 'dispatch')
  ) {
    return undefined;
  }
  const agentDispatchDesc = Object.getOwnPropertyDescriptor(agentProto, agentDispatchSym);
  if (!agentDispatchDesc || !('value' in agentDispatchDesc)) return undefined;
  const agentDispatch: unknown = agentDispatchDesc.value;
  if (
    !isTrustedFunction(agentDispatch, '[dispatch]', 2, TRUSTED_AGENT_DISPATCH_SOURCES) ||
    (baseline && agentDispatch !== baseline.agentDispatch) ||
    Reflect.get(candidate, agentDispatchSym) !== agentDispatch
  ) {
    return undefined;
  }

  if (Reflect.get(candidate, 'closed') !== false || Reflect.get(candidate, 'destroyed') !== false) {
    return undefined;
  }

  const optionsKey = uniqueOwnSymbol(candidate, 'options');
  if (!optionsKey) return undefined;
  const optionsDesc = Object.getOwnPropertyDescriptor(candidate, optionsKey);
  const options: unknown = optionsDesc && 'value' in optionsDesc ? optionsDesc.value : undefined;
  if (
    !options ||
    typeof options !== 'object' ||
    types.isProxy(options) ||
    Object.getPrototypeOf(options) !== Object.prototype
  ) {
    return undefined;
  }
  for (const key of Reflect.ownKeys(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (!descriptor || !('value' in descriptor)) return undefined;
    if (key === 'maxOrigins') {
      if (descriptor.value !== Infinity) return undefined;
    } else if (key === 'connect' || key === 'tls') {
      if (descriptor.value !== undefined) return undefined;
    } else {
      return undefined;
    }
  }

  for (const name of ['webSocketOptions', 'eventSourceOptions'] as const) {
    const key = uniqueOwnSymbol(candidate, name);
    if (key) {
      const valueDesc = Object.getOwnPropertyDescriptor(candidate, key);
      const value: unknown = valueDesc && 'value' in valueDesc ? valueDesc.value : undefined;
      if (
        !value ||
        typeof value !== 'object' ||
        types.isProxy(value) ||
        Object.getPrototypeOf(value) !== Object.prototype ||
        Reflect.ownKeys(value).length !== 0
      ) {
        return undefined;
      }
    }
  }

  const factorySym = uniqueOwnSymbol(candidate, 'factory');
  if (!factorySym) return undefined;
  if (baseline && factorySym !== baseline.factorySym) return undefined;
  const factoryDesc = Object.getOwnPropertyDescriptor(candidate, factorySym);
  if (!factoryDesc || !('value' in factoryDesc)) return undefined;
  const factory: unknown = factoryDesc.value;
  if (
    !isTrustedFunction(factory, 'defaultFactory', 2, TRUSTED_DEFAULT_FACTORY_SOURCES) ||
    (candidate instanceof Agent && factory !== npmDefaultFactory) ||
    (baseline && factory !== baseline.factory)
  ) {
    return undefined;
  }

  return {
    dispatcher: candidate,
    agentProto,
    baseProto,
    baseDispatch,
    agentDispatchSym,
    agentDispatch,
    factorySym,
    factory,
  };
}

const directBaseline: DirectDispatcherBaseline | undefined = (() => {
  const candidate =
    initialDispatchers[0] === undefined && initialDispatchers[1] === undefined
      ? getGlobalDispatcher()
      : initialDispatchers[0] === initialDispatchers[1]
        ? initialDispatchers[0]
        : undefined;
  return inspectDefaultDirectAgent(candidate);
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
        !directBaseline ||
        Boolean(Reflect.get(init, 'dispatcher')) ||
        dispatcherKeys.some((key) => Reflect.get(globalThis, key) !== directBaseline.dispatcher) ||
        !inspectDefaultDirectAgent(directBaseline.dispatcher, directBaseline)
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
