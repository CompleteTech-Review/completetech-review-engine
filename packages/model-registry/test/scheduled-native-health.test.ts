import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRuntimeProbeSchedule } from '../src/probe-schedule.js';
import {
  createScheduledNativeHealthFixture,
  scheduledHealth,
  scheduledReferences,
  scheduledTenantId,
} from './support/scheduled-native-health.js';

const [recovering, steady] = scheduledReferences;
const model = 'claude-sonnet-4-6';

function message(content: unknown[], stopReason: string | null, outputTokens: number) {
  return {
    id: 'msg_scheduled_fixture',
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stopReason,
    usage: { input_tokens: 2, output_tokens: outputTokens },
  };
}

function streamResponse(complete = true) {
  const event = (type: string, data: object) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const body =
    event('message_start', { message: message([], null, 0) }) +
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }) +
    event('content_block_stop', { index: 0 }) +
    (complete
      ? event('message_delta', {
          delta: { stop_reason: 'end_turn' },
          usage: { output_tokens: 3 },
        }) + event('message_stop', {})
      : '');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function structuredResponse() {
  return Response.json(message([{ type: 'text', text: '{"verdict":"ok"}' }], 'end_turn', 3));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('scheduled native health recovery', () => {
  it('records successive outcomes, gates ordinary admission by freshness and stops pending work', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
    const fixture = createScheduledNativeHealthFixture();
    let calls = 0;
    let streams = 0;
    let holdNext = false;
    let releasePending!: () => void;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls++;
      if (holdNext) {
        holdNext = false;
        return new Promise<Response>((_resolve, reject) => {
          releasePending = () => reject(new Error('synthetic fetch released'));
          init.signal?.addEventListener('abort', () => reject(new Error('synthetic abort')), {
            once: true,
          });
        });
      }
      const body = JSON.parse(String(init.body)) as { stream?: boolean; output_config?: unknown };
      if (body.stream) return streamResponse(++streams !== 3);
      return body.output_config
        ? structuredResponse()
        : Response.json(message([{ type: 'text', text: 'ok' }], 'end_turn', 2));
    });
    const schedule = createRuntimeProbeSchedule({
      targets: scheduledReferences.map((reference) => ({ tenantId: scheduledTenantId, reference })),
      intervalMs: 1000,
      runtime: fixture.runtime,
    });

    schedule.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.records.map(({ input }) => input.outcome)).toEqual(['passed', 'passed']);
    expect(scheduledHealth(fixture, recovering)).toMatchObject({ status: 'healthy' });
    await expect(
      fixture.runtime.invoke(scheduledTenantId, recovering, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });

    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.records.map(({ input }) => input.outcome)).toEqual([
      'passed',
      'passed',
      'failed',
      'passed',
    ]);
    expect(scheduledHealth(fixture, recovering)).toMatchObject({ status: 'unhealthy' });
    const beforeDeniedAdmission = calls;
    await expect(
      fixture.runtime.invoke(scheduledTenantId, recovering, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).rejects.toMatchObject({ reason: 'unhealthy' });
    expect(calls).toBe(beforeDeniedAdmission);
    await expect(
      fixture.runtime.invoke(scheduledTenantId, steady, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });

    await vi.advanceTimersByTimeAsync(1000);
    expect(fixture.records.map(({ input }) => input.outcome)).toEqual([
      'passed',
      'passed',
      'failed',
      'passed',
      'passed',
      'passed',
    ]);
    expect(scheduledHealth(fixture, recovering)).toMatchObject({ status: 'healthy' });
    await expect(
      fixture.runtime.invoke(scheduledTenantId, recovering, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });

    holdNext = true;
    await vi.advanceTimersByTimeAsync(1000);
    const beforeStop = fixture.records.length;
    const stop = schedule.stop();
    await stop;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fixture.records).toHaveLength(beforeStop);
    expect(fixture.records.map(({ input }) => input.outcome)).toEqual([
      'passed',
      'passed',
      'failed',
      'passed',
      'passed',
      'passed',
    ]);
    expect(releasePending).toBeTypeOf('function');

    const validUntil = Date.parse(scheduledHealth(fixture, recovering).validUntil!);
    await vi.advanceTimersByTimeAsync(validUntil - Date.now() - 1);
    await expect(
      fixture.runtime.invoke(scheduledTenantId, recovering, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });

    await vi.advanceTimersByTimeAsync(1);
    const beforeExpiredAdmission = calls;
    await expect(
      fixture.runtime.invoke(scheduledTenantId, recovering, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).rejects.toMatchObject({ reason: 'unhealthy' });
    expect(calls).toBe(beforeExpiredAdmission);
  });
});
