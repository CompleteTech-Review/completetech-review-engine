import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, link, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import {
  checkProviderRequest,
  parseStructuredOutput,
  type ProviderAdapter,
  type ProviderRequest,
} from '@ctr/core';
import { MockProviderAdapter } from './mock-provider.js';
import { definePromptFixtures, promptFixtureKey } from './prompt-fixtures.js';

const FORMAT = 'ctr-redacted-fixture/v1';
const REDACTED = '[redacted]';
const MAX_BYTES = 262_144;
const KEY = /^sha256:[a-f0-9]{64}$/;
type Reason = 'invalid' | 'unavailable' | 'duplicate' | 'missing' | 'cancelled' | 'busy';

/** Fixed diagnostics never retain adapter, filesystem, schema or request values. */
export class FixtureRecorderError extends Error {
  constructor(readonly reason: Reason) {
    super(`Fixture recorder ${reason}`);
    this.name = 'FixtureRecorderError';
  }
}
function fail(reason: Reason = 'invalid'): never {
  throw new FixtureRecorderError(reason);
}
function ownedFailure(error: unknown): FixtureRecorderError {
  try {
    const reason: unknown =
      error instanceof FixtureRecorderError
        ? Object.getOwnPropertyDescriptor(error, 'reason')?.value
        : undefined;
    if (
      ['invalid', 'unavailable', 'duplicate', 'missing', 'cancelled', 'busy'].includes(
        reason as string,
      )
    )
      return new FixtureRecorderError(reason as Reason);
  } catch {
    /* Discard reflection failures too. */
  }
  return new FixtureRecorderError('unavailable');
}

/** Inspect data properties only. A throwing reflection trap is rejected by the caller. */
function data(
  value: unknown,
  required: string[],
  optional: string[] = [],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail();
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || ![...required, ...optional].includes(key)) fail();
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor)) fail();
    result[key] = descriptor.value;
  }
  if (required.some((key) => !Object.hasOwn(result, key))) fail();
  return result;
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 1e9) fail();
  return value;
}

/** Own the request before hashing, waiting or passing it to the adapter. */
function requestSnapshot(input: ProviderRequest<unknown>): ProviderRequest<unknown> {
  const value = data(input, ['model', 'messages'], ['maxOutputTokens', 'structuredOutput']);
  if (typeof value.model !== 'string' || value.model.length > 256) fail();
  const messages = value.messages;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 128) fail();
  const owned = [];
  let contentBytes = 0;
  for (let i = 0; i < messages.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(messages, String(i));
    if (!descriptor || !('value' in descriptor)) fail();
    const message = data(descriptor.value, ['role', 'content']);
    if (
      !['system', 'user', 'assistant'].includes(message.role as string) ||
      typeof message.content !== 'string' ||
      message.content.length > 1_000_000
    )
      fail();
    contentBytes += Buffer.byteLength(message.content);
    if (contentBytes > 1_000_000) fail();
    owned.push(
      Object.freeze({
        role: message.role as 'system' | 'user' | 'assistant',
        content: message.content,
      }),
    );
  }
  if (Buffer.byteLength(JSON.stringify(owned)) > 1_000_000) fail();
  const base = {
    model: value.model,
    messages: Object.freeze(owned),
    ...(value.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: value.maxOutputTokens as number }),
  };
  const structured = value.structuredOutput;
  const declaration = structured === undefined ? undefined : data(structured, ['name', 'schema']);
  const checked = checkProviderRequest(
    'fixture-recorder',
    { streaming: true, structuredOutput: true },
    { ...base, ...(declaration === undefined ? {} : { structuredOutput: declaration as never }) },
    'invoke',
  );
  return Object.freeze({
    ...base,
    ...(checked === undefined ? {} : { structuredOutput: checked }),
  });
}

interface Envelope {
  format: typeof FORMAT;
  key: string;
  policy: string;
  structured: boolean;
  text: string;
  finishReason: 'stop' | 'length';
  usage: { inputTokens: number; outputTokens: number };
}

export interface FixtureRecorderOptions {
  /** Existing private directory. Its ancestors and all processes with this UID are trusted. */
  readonly directory: string;
  /** Source-owned public protocol tokens only; never derive these from an output or request. */
  readonly publicStrings?: readonly string[];
  readonly timeoutMs?: number;
}

/** Explicit capture only. Construction/replay never invokes the injected adapter. */
export class FixtureRecorder {
  private readonly directory: string;
  private readonly publicStrings: ReadonlySet<string>;
  private readonly policy: string;
  private readonly timeoutMs: number;
  private active = false;

  constructor(options: FixtureRecorderOptions) {
    try {
      const config = data(options, ['directory'], ['publicStrings', 'timeoutMs']);
      if (typeof config.directory !== 'string' || !isAbsolute(config.directory)) fail();
      this.directory = resolve(config.directory);
      const tokens = config.publicStrings === undefined ? [] : config.publicStrings;
      if (!Array.isArray(tokens) || tokens.length > 64) fail();
      const copied: string[] = [];
      for (let i = 0; i < tokens.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(tokens, String(i));
        if (!descriptor || !('value' in descriptor)) fail();
        const token: unknown = descriptor.value;
        if (typeof token !== 'string' || !/^[A-Za-z][A-Za-z0-9_./:-]{0,63}$/.test(token)) fail();
        copied.push(token);
      }
      if (new Set(copied).size !== copied.length) fail();
      this.publicStrings = new Set(copied);
      this.policy = createHash('sha256').update(JSON.stringify(copied.sort())).digest('hex');
      this.timeoutMs = config.timeoutMs === undefined ? 5000 : (config.timeoutMs as number);
      if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 30_000)
        fail();
    } catch {
      throw new FixtureRecorderError('invalid');
    }
  }

  /** The adapter must already enforce actual tenant, terms, credential and budget admission. */
  async record(
    adapter: ProviderAdapter,
    input: ProviderRequest<unknown>,
    signal?: AbortSignal,
  ): Promise<string> {
    if (this.active) fail('busy');
    this.active = true;
    const controller = new AbortController();
    const abort = () => controller.abort();
    try {
      if (signal !== undefined && !(signal instanceof AbortSignal)) fail();
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    } catch {
      this.active = false;
      fail();
    }
    const timer = setTimeout(abort, this.timeoutMs);
    const current = () => {
      if (controller.signal.aborted) fail('cancelled');
    };
    const work = (async () => {
      try {
        current();
        const request = requestSnapshot(input);
        const key = promptFixtureKey(request);
        if (await this.read(key)) fail('duplicate');
        current();
        const expectedProvider = adapter.provider;
        if (typeof expectedProvider !== 'string') fail();
        const capabilities = data(adapter.capabilities, ['streaming', 'structuredOutput']);
        if (
          typeof capabilities.streaming !== 'boolean' ||
          typeof capabilities.structuredOutput !== 'boolean'
        )
          fail();
        // A separate compilation prevents the adapter from mutating our retained schema.
        const sent = requestSnapshot(request);
        checkProviderRequest(
          'fixture-recorder',
          { streaming: capabilities.streaming, structuredOutput: capabilities.structuredOutput },
          sent,
          'invoke',
        );
        const raw = await adapter.invoke(sent, { signal: controller.signal });
        current();
        const response = data(
          raw,
          ['provider', 'model', 'text', 'finishReason', 'usage'],
          ['output'],
        );
        const usage = data(response.usage, ['inputTokens', 'outputTokens']);
        if (
          response.provider !== expectedProvider ||
          response.model !== request.model ||
          typeof response.text !== 'string' ||
          response.text.length > MAX_BYTES ||
          Buffer.byteLength(response.text) > MAX_BYTES ||
          !['stop', 'length'].includes(response.finishReason as string)
        )
          fail();
        const ownedUsage = {
          inputTokens: integer(usage.inputTokens),
          outputTokens: integer(usage.outputTokens),
        };
        if (
          request.maxOutputTokens !== undefined &&
          ownedUsage.outputTokens > request.maxOutputTokens
        )
          fail();
        let text = REDACTED;
        if (request.structuredOutput) {
          const parsed = await parseStructuredOutput(
            'fixture-recorder',
            request.structuredOutput.schema,
            response.text,
          );
          text = JSON.stringify(this.redact(parsed, false));
          await parseStructuredOutput('fixture-recorder', request.structuredOutput.schema, text);
        }
        current();
        const envelope: Envelope = {
          format: FORMAT,
          key,
          policy: this.policy,
          structured: request.structuredOutput !== undefined,
          text,
          finishReason: response.finishReason as 'stop' | 'length',
          usage: ownedUsage,
        };
        await this.write(envelope, current);
        return key;
      } catch (error) {
        throw ownedFailure(error);
      } finally {
        this.active = false;
      }
    })();
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => reject(new FixtureRecorderError('cancelled')),
        { once: true },
      );
      if (controller.signal.aborted) reject(new FixtureRecorderError('cancelled'));
    });
    try {
      return await Promise.race([work, cancelled]);
    } finally {
      clearTimeout(timer);
      try {
        signal?.removeEventListener('abort', abort);
      } catch {
        /* No untrusted diagnostics. */
      }
    }
  }

  /** Reload from disk; original request stays in memory and unknown prompts fail. */
  async replay(input: ProviderRequest<unknown>): Promise<MockProviderAdapter> {
    try {
      const request = requestSnapshot(input);
      const envelope = await this.read(promptFixtureKey(request));
      if (!envelope) fail('missing');
      if (envelope.structured !== (request.structuredOutput !== undefined)) fail();
      if (request.structuredOutput)
        await parseStructuredOutput(
          'fixture-recorder',
          request.structuredOutput.schema,
          envelope.text,
        );
      return new MockProviderAdapter({
        fixtures: definePromptFixtures([
          {
            request,
            fixture: {
              outcome: 'success',
              text: envelope.text,
              usage: envelope.usage,
              finishReason: envelope.finishReason,
            },
          },
        ]),
      });
    } catch (error) {
      throw ownedFailure(error);
    }
  }

  private redact(input: unknown, verify: boolean, depth = 0, budget = { nodes: 0 }): unknown {
    if (++budget.nodes > 4000 || depth > 32) fail();
    if (input === null) return null;
    if (typeof input === 'string') {
      if (verify && input !== REDACTED && !this.publicStrings.has(input)) fail();
      return this.publicStrings.has(input) ? input : REDACTED;
    }
    if (typeof input === 'number') {
      if (verify && input !== 0) fail();
      return 0;
    }
    if (typeof input === 'boolean') {
      if (verify && input) fail();
      return false;
    }
    if (!input || typeof input !== 'object') fail();
    if (Array.isArray(input)) return input.map((v) => this.redact(v, verify, depth + 1, budget));
    const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const [key, value] of Object.entries(input)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) fail();
      result[key] = this.redact(value, verify, depth + 1, budget);
    }
    return result;
  }

  private async root(): Promise<void> {
    const stat = await lstat(this.directory);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700)
      fail('unavailable');
  }
  private filename(key: string): string {
    if (!KEY.test(key)) fail();
    return join(this.directory, `${key.slice(7)}.json`);
  }
  private async read(key: string): Promise<Envelope | undefined> {
    await this.root();
    let file;
    try {
      file = await open(
        this.filename(key),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o777) !== 0o600 ||
        stat.size > MAX_BYTES ||
        stat.nlink !== 1
      )
        fail();
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let bytesRead = 0;
      while (bytesRead < buffer.length) {
        const next = await file.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
        if (next.bytesRead === 0) break;
        bytesRead += next.bytesRead;
      }
      if (bytesRead > MAX_BYTES) fail();
      const bytes = buffer.subarray(0, bytesRead);
      const parsed = data(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)), [
        'format',
        'key',
        'policy',
        'structured',
        'text',
        'finishReason',
        'usage',
      ]);
      const usage = data(parsed.usage, ['inputTokens', 'outputTokens']);
      if (
        parsed.format !== FORMAT ||
        parsed.key !== key ||
        parsed.policy !== this.policy ||
        typeof parsed.structured !== 'boolean' ||
        typeof parsed.text !== 'string' ||
        !['stop', 'length'].includes(parsed.finishReason as string)
      )
        fail();
      if (parsed.structured) {
        if (JSON.stringify(this.redact(JSON.parse(parsed.text), true)) !== parsed.text) fail();
      } else if (parsed.text !== REDACTED) fail();
      const envelope: Envelope = {
        format: FORMAT,
        key,
        policy: this.policy,
        structured: parsed.structured,
        text: parsed.text,
        finishReason: parsed.finishReason as 'stop' | 'length',
        usage: {
          inputTokens: integer(usage.inputTokens),
          outputTokens: integer(usage.outputTokens),
        },
      };
      if (!bytes.equals(Buffer.from(JSON.stringify(envelope)))) fail();
      return envelope;
    } finally {
      await file.close();
    }
  }
  private async write(envelope: Envelope, current: () => void): Promise<void> {
    const bytes = Buffer.from(JSON.stringify(envelope));
    if (bytes.length > MAX_BYTES) fail();
    await this.root();
    const temporary = join(this.directory, `.capture-${randomUUID()}`);
    const file = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      // Creation mode is filtered by umask; normalize this exclusively owned descriptor.
      await file.chmod(0o600);
      await file.writeFile(bytes);
      await file.sync();
      const stat = await file.stat();
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o777) !== 0o600 ||
        stat.nlink !== 1 ||
        stat.size !== bytes.length
      )
        fail();
      current();
      try {
        await link(temporary, this.filename(envelope.key));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') fail('duplicate');
        throw error;
      }
    } finally {
      await file.close();
      await unlink(temporary);
    }
    const directory = await open(
      this.directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  }
}
