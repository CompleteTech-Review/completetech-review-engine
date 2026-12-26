import { ProviderError } from '@ctr/core';
import { nativeAnthropicError } from './native-errors.js';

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

  wait<T>(start: () => Promise<T>): Promise<T> {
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
        trackOperationCleanup(this.signal, pending);
      } catch (error) {
        this.signal.removeEventListener('abort', abort);
        reject(error);
        return;
      }
      // Attach both handlers even if start() synchronously aborted the operation.
      pending.then(
        (value) => {
          this.signal.removeEventListener('abort', abort);
          if (this.signal.aborted) reject(this.signal.reason);
          else resolve(value);
        },
        (error: unknown) => {
          this.signal.removeEventListener('abort', abort);
          reject(this.signal.aborted ? this.signal.reason : error);
        },
      );
    });
  }

  close(): void {
    clearTimeout(this.timer);
    this.caller?.removeEventListener('abort', this.onAbort);
    // Also stop a policy/transport promise which lost a deadline race.
    if (!this.signal.aborted) this.onAbort();
  }
}

export async function post(
  operation: Operation,
  headers: Record<string, string>,
  body: string,
  stream: boolean,
  destination = 'https://api.anthropic.com/v1/messages',
): Promise<Response> {
  const response = await operation.wait(() =>
    fetch(destination, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        accept: stream ? 'text/event-stream' : 'application/json',
      },
      body,
      redirect: 'error',
      signal: operation.signal,
    }),
  );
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
    const closing = response.body?.cancel();
    if (closing) {
      trackOperationCleanup(operation.signal, closing);
      void closing.catch(() => {});
    }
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
    const closing = reader.cancel();
    trackOperationCleanup(operation.signal, closing);
    void closing.catch(() => {});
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
    const closing = reader.cancel();
    trackOperationCleanup(operation.signal, closing);
    void closing.catch(() => {});
    reader.releaseLock();
  }
}
