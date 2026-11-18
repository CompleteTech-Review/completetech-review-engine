import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile, chmod, symlink, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import type { ProviderAdapter, ProviderRequest, ProviderResponse } from '@ctr/core';
import { FixtureRecorder, FixtureRecorderError } from '../src/fixture-recorder.js';
import { MockProviderAdapter } from '../src/mock-provider.js';
import { promptFixtureKey } from '../src/prompt-fixtures.js';
import { ReviewFindingsSchema } from '../src/fixture-gateway.js';

const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
async function setup(publicStrings: string[] = []) {
  const directory = await mkdtemp(join(tmpdir(), 'ctr-recorder-'));
  roots.push(directory);
  await chmod(directory, 0o700);
  return { directory, recorder: new FixtureRecorder({ directory, publicStrings }) };
}
const request: ProviderRequest<unknown> = {
  model: 'synthetic-model',
  messages: [{ role: 'user', content: 'PRIVATE_PROMPT_CANARY' }],
};
const rawText = 'PRIVATE_OUTPUT_CANARY authorization: Bearer SYNTHETIC_CREDENTIAL_CANARY';
function adapter(text = rawText) {
  const delegate = new MockProviderAdapter({
    respond: () => ({
      outcome: 'success',
      text,
      usage: { inputTokens: 11, outputTokens: 7 },
      finishReason: 'stop',
    }),
  });
  const invoke = vi.fn(delegate.invoke.bind(delegate));
  return {
    adapter: {
      provider: delegate.provider,
      capabilities: delegate.capabilities,
      invoke: invoke as ProviderAdapter['invoke'],
      stream: delegate.stream.bind(delegate),
    } satisfies ProviderAdapter,
    invoke,
  };
}
async function bytes(directory: string) {
  return (
    await Promise.all(
      (await readdir(directory)).map((name) => readFile(join(directory, name), 'utf8')),
    )
  ).join('');
}
const reason = (value: string) => ({ name: 'FixtureRecorderError', reason: value });

describe('explicit redacted fixture capture and disk replay', () => {
  it.each([0o200, 0o400, 0o600])(
    'round-trips under owner-bit restrictive umask %i',
    async (mask) => {
      const { directory, recorder } = await setup();
      const live = adapter();
      const previous = process.umask(mask);
      try {
        const key = await recorder.record(live.adapter, request);
        const file = await stat(join(directory, `${key.slice(7)}.json`));
        expect(file.mode & 0o777).toBe(0o600);
        expect(file.isFile()).toBe(true);
        expect(file.uid).toBe(process.getuid!());
        const replay = await recorder.replay(request);
        expect((await replay.invoke(request)).text).toBe('[redacted]');
        expect(live.invoke).toHaveBeenCalledTimes(1);
      } finally {
        process.umask(previous);
      }
    },
  );

  it('records a synthetic adapter invocation, reloads, and deterministically replays invoke/stream', async () => {
    const { directory, recorder } = await setup();
    const live = adapter();
    const key = await recorder.record(live.adapter, request);
    expect(key).toBe(promptFixtureKey(request));
    expect(live.invoke).toHaveBeenCalledTimes(1);
    const persisted = await bytes(directory);
    for (const canary of [
      'PRIVATE_PROMPT_CANARY',
      'PRIVATE_OUTPUT_CANARY',
      'SYNTHETIC_CREDENTIAL_CANARY',
      'synthetic-model',
    ])
      expect(persisted).not.toContain(canary);
    const replay = await new FixtureRecorder({ directory }).replay(request);
    const first = await replay.invoke(request);
    expect(first).toMatchObject({
      provider: 'mock',
      text: '[redacted]',
      usage: { inputTokens: 11, outputTokens: 7 },
      finishReason: 'stop',
    });
    expect(await replay.invoke({ ...request, messages: [...request.messages] })).toEqual(first);
    const events = [];
    for await (const event of replay.stream(request)) events.push(event);
    expect(events).toEqual([
      { type: 'text_delta', text: '[redacted]' },
      { type: 'completed', usage: first.usage, finishReason: 'stop' },
    ]);
    await expect(replay.invoke({ ...request, model: 'different' })).rejects.toMatchObject({
      name: 'MissingPromptFixtureError',
    });
    await expect(recorder.replay({ ...request, model: 'different' })).rejects.toMatchObject(
      reason('missing'),
    );
    expect(live.invoke).toHaveBeenCalledTimes(1);
    expect(await readdir(directory)).toEqual([`${key.slice(7)}.json`]);
  });

  it('retains declared public finding semantics, validates JSON, and removes private scalar values', async () => {
    const publicStrings = ['high', 'model', 'file', 'public-rule'];
    const { directory, recorder } = await setup(publicStrings);
    const structured: ProviderRequest<unknown> = {
      ...request,
      structuredOutput: { name: 'findings', schema: ReviewFindingsSchema },
    };
    const finding = {
      rule: 'public-rule',
      file: 'PRIVATE_FILE_CANARY',
      title: 'PRIVATE_TITLE_CANARY',
      body: rawText,
      severity: 'high',
      source: 'model',
      scope: 'file',
      confidence: 0.93,
      ignoredPrivateKey: 'PRIVATE_EXTRA_CANARY',
    };
    const live = adapter(JSON.stringify({ findings: [finding] }));
    await recorder.record(live.adapter, structured);
    const persisted = await bytes(directory);
    for (const canary of ['PRIVATE_', 'SYNTHETIC_CREDENTIAL_CANARY', '0.93', 'ignoredPrivateKey'])
      expect(persisted).not.toContain(canary);
    publicStrings.push('PRIVATE_TITLE_CANARY'); // Constructor owns its policy snapshot.
    const replay = await new FixtureRecorder({
      directory,
      publicStrings: publicStrings.slice(0, -1),
    }).replay(structured);
    const output = (await replay.invoke(structured)).output;
    expect(output).toEqual({
      findings: [
        {
          rule: 'public-rule',
          file: '[redacted]',
          title: '[redacted]',
          body: '[redacted]',
          severity: 'high',
          source: 'model',
          scope: 'file',
          confidence: 0,
        },
      ],
    });
    expect(ReviewFindingsSchema.safeParse(output).success).toBe(true);
    await expect(new FixtureRecorder({ directory }).replay(structured)).rejects.toBeInstanceOf(
      FixtureRecorderError,
    );
  });

  it('refuses schema-invalid originals and redactions incompatible with required literals', async () => {
    const { directory, recorder } = await setup();
    const structured = {
      ...request,
      structuredOutput: { name: 'status', schema: z.object({ status: z.literal('ok') }) },
    };
    for (const text of ['not-json', '{"status":"bad"}', '{"status":"ok"}']) {
      await expect(recorder.record(adapter(text).adapter, structured)).rejects.toBeInstanceOf(
        FixtureRecorderError,
      );
      expect(await readdir(directory)).toEqual([]);
    }
    const allowed = new FixtureRecorder({ directory, publicStrings: ['ok'] });
    await allowed.record(adapter('{"status":"ok"}').adapter, structured);
    expect((await (await allowed.replay(structured)).invoke(structured)).output).toEqual({
      status: 'ok',
    });
  });

  it('redacts nested scalar types, bounds structural work and rejects unsafe schema keys', async () => {
    const { directory, recorder } = await setup(['ok']);
    const structured = {
      ...request,
      structuredOutput: {
        name: 'nested',
        schema: z.object({
          values: z.array(z.number()),
          flags: z.array(z.boolean()),
          absent: z.null(),
          nested: z.object({ label: z.string() }),
        }),
      },
    };
    await recorder.record(
      adapter('{"values":[987654321],"flags":[true,false],"absent":null,"nested":{"label":"ok"}}')
        .adapter,
      structured,
    );
    expect((await (await recorder.replay(structured)).invoke(structured)).output).toEqual({
      values: [0],
      flags: [false, false],
      absent: null,
      nested: { label: 'ok' },
    });
    expect(await bytes(directory)).not.toContain('987654321');
    for (const [schema, text] of [
      [z.array(z.string()), JSON.stringify(new Array(4001).fill('PRIVATE_NODE_CANARY'))],
      [z.object({ 'unsafe-key': z.string() }), '{"unsafe-key":"PRIVATE_VALUE_CANARY"}'],
    ] as const) {
      const input = { ...request, structuredOutput: { name: 'bounded', schema } };
      await expect(recorder.record(adapter(text).adapter, input)).rejects.toBeInstanceOf(
        FixtureRecorderError,
      );
    }
    expect(await readdir(directory)).toHaveLength(1);
    for (const options of [
      { directory, publicStrings: null },
      { directory, publicStrings: ['ok', 'ok'] },
      { directory, timeoutMs: 0 },
      { directory: 'relative' },
    ])
      expect(() => new FixtureRecorder(options as never)).toThrow(FixtureRecorderError);
  });

  it('does not overwrite duplicates or invoke again; two recorders race without clobber', async () => {
    const { directory, recorder } = await setup();
    const live = adapter();
    await recorder.record(live.adapter, request);
    const original = await bytes(directory);
    await expect(recorder.record(live.adapter, request)).rejects.toMatchObject(reason('duplicate'));
    expect(live.invoke).toHaveBeenCalledTimes(1);
    expect(await bytes(directory)).toBe(original);
    const secondRequest = { ...request, model: 'raced' };
    const results = await Promise.allSettled([
      recorder.record(live.adapter, secondRequest),
      new FixtureRecorder({ directory }).record(live.adapter, secondRequest),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect((await readdir(directory)).filter((name) => name.startsWith('.capture-'))).toEqual([]);
  });

  it('owns the request before awaits and adapter responses before schema validation', async () => {
    const { directory, recorder } = await setup(['ok']);
    const input = {
      model: 'owned',
      messages: [{ role: 'user' as const, content: 'original' }],
      structuredOutput: { name: 'status', schema: z.object({ status: z.literal('ok') }) },
    };
    const original = { ...input, messages: input.messages.map((m) => ({ ...m })) };
    let release!: (response: ProviderResponse<unknown>) => void;
    const live = adapter();
    live.invoke.mockImplementation((sent) => {
      expect(sent).toMatchObject(original);
      expect(Object.isFrozen(sent.messages)).toBe(true);
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const recording = recorder.record(live.adapter, input);
    input.model = 'mutated';
    input.messages[0]!.content = 'mutated';
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    const response = {
      provider: 'mock',
      model: 'owned',
      text: '{"status":"ok"}',
      output: undefined,
      finishReason: 'stop' as const,
      usage: { inputTokens: 5, outputTokens: 3 },
    };
    release(response);
    queueMicrotask(() => {
      response.text = rawText;
      response.usage.inputTokens = 999;
    });
    await recording;
    expect(
      (
        await (
          await new FixtureRecorder({ directory, publicStrings: ['ok'] }).replay(original)
        ).invoke(original)
      ).usage.inputTokens,
    ).toBe(5);
  });

  it('rejects accessors, malformed usage, mismatched identity, oversized output and raw exceptions without leakage', async () => {
    const { directory, recorder } = await setup();
    const getter = vi.fn(() => rawText);
    const bad = [
      {
        provider: 'mock',
        model: request.model,
        text: rawText,
        finishReason: 'stop',
        usage: { inputTokens: -1, outputTokens: 0 },
      },
      {
        provider: 'other',
        model: request.model,
        text: rawText,
        finishReason: 'stop',
        usage: { inputTokens: 0, outputTokens: 0 },
      },
      {
        provider: 'mock',
        model: request.model,
        text: 'x'.repeat(262145),
        finishReason: 'stop',
        usage: { inputTokens: 0, outputTokens: 0 },
      },
      {
        provider: 'mock',
        model: request.model,
        get text() {
          return getter();
        },
        finishReason: 'stop',
        usage: { inputTokens: 0, outputTokens: 0 },
      },
    ];
    for (const response of bad) {
      const live = adapter();
      live.invoke.mockResolvedValue(response as ProviderResponse<unknown>);
      await expect(recorder.record(live.adapter, request)).rejects.toBeInstanceOf(
        FixtureRecorderError,
      );
    }
    expect(getter).not.toHaveBeenCalled();
    const live = adapter();
    live.invoke.mockRejectedValue(new Error(rawText));
    const error = await recorder.record(live.adapter, request).catch((e: unknown) => e);
    expect(error).toMatchObject(reason('unavailable'));
    expect(String(error)).not.toContain('CANARY');
    expect(Object.hasOwn(error as object, 'cause')).toBe(false);
    const forged = new FixtureRecorderError('invalid');
    forged.message = rawText;
    live.invoke.mockRejectedValue(forged);
    expect(
      String(await recorder.record(live.adapter, request).catch((e: unknown) => e)),
    ).not.toContain('CANARY');
    expect(await readdir(directory)).toEqual([]);
  });

  it('rejects request accessors, sparse messages, bounds and unsupported schemas before adapter work', async () => {
    const { recorder } = await setup();
    const live = adapter();
    const getter = vi.fn(() => request.model);
    for (const input of [
      {
        ...request,
        get model() {
          return getter();
        },
      },
      { ...request, messages: new Array(1) },
      { ...request, messages: [{ role: 'user', content: 'x'.repeat(1_000_001) }] },
      {
        ...request,
        structuredOutput: { name: 'unsupported', schema: z.string().transform(() => rawText) },
      },
    ])
      await expect(
        recorder.record(live.adapter, input as ProviderRequest<unknown>),
      ).rejects.toBeInstanceOf(FixtureRecorderError);
    await expect(
      recorder.record(
        { ...live.adapter, capabilities: { streaming: true, structuredOutput: false } },
        { ...request, structuredOutput: { name: 'unavailable', schema: z.string() } },
      ),
    ).rejects.toBeInstanceOf(FixtureRecorderError);
    expect(live.invoke).not.toHaveBeenCalled();
    expect(getter).not.toHaveBeenCalled();
  });

  it('bounds cancellation and keeps the concurrency slot until unresolved adapter work settles', async () => {
    const { directory } = await setup();
    const recorder = new FixtureRecorder({ directory, timeoutMs: 100 });
    const live = adapter();
    let release!: (v: ProviderResponse<unknown>) => void;
    live.invoke.mockImplementation(
      async () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await expect(recorder.record(live.adapter, request)).rejects.toMatchObject(reason('cancelled'));
    await expect(recorder.record(live.adapter, request)).rejects.toMatchObject(reason('busy'));
    release({
      provider: 'mock',
      model: request.model,
      text: rawText,
      output: undefined,
      finishReason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    await vi.waitFor(async () => expect(await readdir(directory)).toEqual([]));
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      new FixtureRecorder({ directory }).record(adapter().adapter, request, aborted.signal),
    ).rejects.toMatchObject(reason('cancelled'));
  });

  it('rejects unsafe directories, symlink files and corrupt/noncanonical/unsafe envelopes', async () => {
    const { directory, recorder } = await setup();
    const live = adapter();
    await chmod(directory, 0o755);
    await expect(recorder.record(live.adapter, request)).rejects.toBeInstanceOf(
      FixtureRecorderError,
    );
    expect(live.invoke).not.toHaveBeenCalled();
    await chmod(directory, 0o700);
    const key = await recorder.record(live.adapter, request);
    const path = join(directory, `${key.slice(7)}.json`);
    const original = await readFile(path, 'utf8');
    for (const replacement of [
      original + ' ',
      '{',
      original.replace('[redacted]', 'PRIVATE_OUTPUT_CANARY'),
      'x'.repeat(262145),
    ]) {
      await writeFile(path, replacement, { mode: 0o600 });
      await expect(recorder.replay(request)).rejects.toBeInstanceOf(FixtureRecorderError);
    }
    await rm(path);
    await symlink(join(directory, 'missing-target'), path);
    await expect(recorder.replay(request)).rejects.toBeInstanceOf(FixtureRecorderError);
    await rm(path);
    await writeFile(path, original, { mode: 0o644 });
    // The creation mode is filtered by the inherited umask; set and prove the unsafe bits.
    await chmod(path, 0o644);
    expect((await stat(path)).mode & 0o777).toBe(0o644);
    await expect(recorder.replay(request)).rejects.toBeInstanceOf(FixtureRecorderError);
  });
});
