import { afterEach, describe, expect, it, vi } from 'vitest';
import { registryProviderFingerprint } from '@ctr/db';
import { createRuntimeProbeSchedule } from '../src/probe-schedule.js';
import { decideFallbackSubstitution } from '../src/fallback-list.js';
import {
  createScheduledNativeHealthFixture,
  scheduledHealth,
  scheduledReferences,
  scheduledTenantId,
} from './support/scheduled-native-health.js';

const [preferred, next] = scheduledReferences;
const blocked = { modelId: '30000000-0000-4000-8000-000000000003', modelVersion: 1 };
const approved = [blocked, preferred, next] as const;
const model = 'claude-sonnet-4-6';

function message(content: unknown[], stopReason: string | null, outputTokens: number) {
  return {
    id: 'msg_fallback_expiry_fixture',
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stopReason,
    usage: { input_tokens: 2, output_tokens: outputTokens },
  };
}

function streamResponse() {
  const event = (type: string, data: object) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const body =
    event('message_start', { message: message([], null, 0) }) +
    event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
    event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }) +
    event('content_block_stop', { index: 0 }) +
    event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }) +
    event('message_stop', {});
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function structuredResponse() {
  return Response.json(message([{ type: 'text', text: '{"verdict":"ok"}' }], 'end_turn', 3));
}

describe('scheduled health and fallback expiry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('selects from exact-version scheduled health at each validity boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
    const fixture = createScheduledNativeHealthFixture();
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { stream?: boolean; output_config?: unknown };
      if (body.stream) return streamResponse();
      return body.output_config
        ? structuredResponse()
        : Response.json(message([{ type: 'text', text: 'ok' }], 'end_turn', 2));
    });
    const schedules: ReturnType<typeof createRuntimeProbeSchedule>[] = [];

    const observe = async (reference: (typeof scheduledReferences)[number]) => {
      const schedule = createRuntimeProbeSchedule({
        targets: [{ tenantId: scheduledTenantId, reference }],
        intervalMs: 1_000_000,
        runtime: fixture.runtime,
      });
      schedules.push(schedule);
      schedule.start();
      await vi.advanceTimersByTimeAsync(0);
    };

    const availability = (reference: (typeof approved)[number]) => {
      if (reference === blocked) return false;
      const health = scheduledHealth(fixture, reference);
      return (
        health.status === 'healthy' &&
        health.checkedAt !== null &&
        health.validUntil !== null &&
        Date.parse(health.checkedAt) <= Date.now() &&
        Date.now() < Date.parse(health.validUntil)
      );
    };
    const select = () =>
      decideFallbackSubstitution({
        approved,
        snapshot: [
          {
            reference: blocked,
            providerId: 'mock',
            providerFingerprint: registryProviderFingerprint('mock'),
            available: availability(blocked),
          },
          {
            reference: preferred,
            providerId: 'openai',
            providerFingerprint: registryProviderFingerprint('openai'),
            available: availability(preferred),
          },
          {
            reference: next,
            providerId: 'anthropic',
            providerFingerprint: registryProviderFingerprint('anthropic'),
            available: availability(next),
          },
        ],
        blockedProviders: [],
        blockedModels: [blocked],
        otherReviewerFingerprints: [],
      });

    await observe(preferred);
    expect(fixture.records.map(({ input }) => input.outcome)).toEqual(['passed']);
    await vi.advanceTimersByTimeAsync(120_000);
    await observe(next);
    expect(fixture.records.map(({ input }) => input.outcome)).toEqual(['passed', 'passed']);

    await vi.advanceTimersByTimeAsync(179_999);
    expect(select()).toMatchObject({ outcome: 'substituted', selected: preferred });
    await expect(
      fixture.runtime.invoke(scheduledTenantId, preferred, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });

    await vi.advanceTimersByTimeAsync(1);
    expect(availability(preferred)).toBe(false);
    expect(availability(next)).toBe(true);
    expect(select()).toMatchObject({
      outcome: 'substituted',
      selected: next,
      rejected: [
        { reference: blocked, reason: 'model_blocked' },
        { reference: preferred, reason: 'unavailable' },
      ],
    });
    await expect(
      fixture.runtime.invoke(scheduledTenantId, next, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });

    await vi.advanceTimersByTimeAsync(120_000);
    expect(select()).toMatchObject({ outcome: 'no_candidate' });
    await expect(
      fixture.runtime.invoke(scheduledTenantId, next, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).rejects.toMatchObject({ reason: 'unhealthy' });

    await observe(preferred);
    expect(select()).toMatchObject({ outcome: 'substituted', selected: preferred });
    await expect(
      fixture.runtime.invoke(scheduledTenantId, preferred, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic admission' }],
      }),
    ).resolves.toMatchObject({ text: 'ok' });
    await Promise.all(schedules.map((schedule) => schedule.stop()));
  });
});
