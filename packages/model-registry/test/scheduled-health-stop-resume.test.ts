import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  registryProviderFingerprint,
  type ModelRegistryStore,
  type RegistryModelReference,
  type RegistrySelection,
} from '@ctr/db';
import { AnthropicProviderAdapter, getAnthropicTextModelProfile } from '@ctr/provider-runtime';
import { decideFallbackSubstitution } from '../src/fallback-list.js';
import { createRuntimeProbeSchedule } from '../src/probe-schedule.js';
import { RegistryRuntime } from '../src/runtime.js';
import {
  createScheduledNativeHealthFixture,
  scheduledCredential,
  scheduledHealth,
  scheduledReferences,
  scheduledTenantId,
} from './support/scheduled-native-health.js';

const [first, second] = scheduledReferences;
const independentTenantId = '10000000-0000-4000-8000-000000000002';
const model = 'claude-sonnet-4-6';
const anthropicFingerprint = registryProviderFingerprint('anthropic');

function message(content: unknown[], stopReason: string | null, outputTokens: number) {
  return {
    id: 'msg_stop_resume_fixture',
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
    event('message_delta', {
      delta: { stop_reason: 'end_turn' },
      usage: { output_tokens: 3 },
    }) +
    event('message_stop', {});
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function structuredResponse() {
  return Response.json(message([{ type: 'text', text: '{"verdict":"ok"}' }], 'end_turn', 3));
}

function plainResponse() {
  return Response.json(message([{ type: 'text', text: 'ok' }], 'end_turn', 2));
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Reuse createScheduledNativeHealthFixture() over a single tenant-scoped store so
 * scheduledTenantId and independentTenantId share one RegistryRuntime and the exact
 * same model references while keeping persisted health isolated per tenant.
 */
function createMultiTenantScheduledHarness() {
  const base = createScheduledNativeHealthFixture();
  const independentSelections = new Map<string, RegistrySelection>();
  let activationContract: { version: string; sha256: string } | undefined;

  for (const [key, selection] of base.selections.entries()) {
    const cloned = structuredClone(selection);
    if (!cloned.activationReview) throw new Error('missing synthetic activation review');
    activationContract ??= {
      version: cloned.activationReview.contractVersion,
      sha256: cloned.activationReview.contractSha256,
    };
    independentSelections.set(key, {
      ...cloned,
      activationReview: {
        ...cloned.activationReview,
        id: `50000000-0000-4000-8000-${cloned.model.version.toString().padStart(12, '0')}`,
        tenantId: independentTenantId,
      },
    });
  }
  if (!activationContract) throw new Error('missing synthetic activation contract');

  const selectionMap = (tenantId: string) => {
    if (tenantId === scheduledTenantId) return base.selections;
    if (tenantId === independentTenantId) return independentSelections;
    return undefined;
  };

  const unused = async (): Promise<never> => {
    throw new Error('unexpected registry operation');
  };

  const store: ModelRegistryStore = {
    getSelection: async (tenantId, reference) => {
      const selected = selectionMap(tenantId)?.get(
        `${reference.modelId}:${reference.modelVersion}`,
      );
      return selected && structuredClone(selected);
    },
    recordProbe: async (tenantId, input) => {
      base.records.push({ tenantId, input: structuredClone(input) });
      const target = selectionMap(tenantId);
      const key = `${input.modelId}:${input.modelVersion}`;
      const selected = target?.get(key);
      if (selected && target) {
        target.set(key, {
          ...selected,
          model: {
            ...selected.model,
            health: {
              status: input.outcome === 'passed' ? 'healthy' : 'unhealthy',
              checkedAt: input.checkedAt,
              validUntil: new Date(Date.parse(input.checkedAt) + 300_000).toISOString(),
            },
          },
        });
      }
    },
    listProbes: unused,
    recordHealth: unused,
    registerConnection: unused,
    registerModel: unused,
    setConnectionEnabled: unused,
    revokeConnection: unused,
    setModelEnabled: unused,
  };

  const runtime = new RegistryRuntime({
    store,
    providers: [
      {
        providerId: 'anthropic',
        endpointOrigin: 'https://api.anthropic.com',
        requiresCredential: true,
        activationContract,
        modelProfile: getAnthropicTextModelProfile,
        createAdapter: async (_connection, credential, _signal, context) => {
          if (credential !== scheduledCredential) throw new Error('synthetic credential mismatch');
          return new AnthropicProviderAdapter({ apiKey: credential, authorize: context.authorize });
        },
      },
    ],
    resolveCredential: async () => scheduledCredential,
    timeoutMs: 5000,
  });

  const healthFor = (tenantId: string, reference: RegistryModelReference) => {
    if (tenantId === scheduledTenantId) return scheduledHealth(base, reference);
    const selected = selectionMap(tenantId)?.get(`${reference.modelId}:${reference.modelVersion}`);
    if (!selected) throw new Error('missing synthetic model selection');
    return selected.model.health;
  };

  const fallbackFor = (tenantId: string, approved: readonly RegistryModelReference[]) => {
    const now = Date.now();
    return decideFallbackSubstitution({
      approved,
      snapshot: scheduledReferences.map((reference) => {
        const health = healthFor(tenantId, reference);
        return {
          reference,
          providerId: 'anthropic',
          providerFingerprint: anthropicFingerprint,
          available:
            health.status === 'healthy' &&
            health.validUntil !== null &&
            Date.parse(health.validUntil) > now,
        };
      }),
      blockedProviders: [],
      blockedModels: [],
      otherReviewerFingerprints: [],
    });
  };

  return {
    base,
    runtime,
    records: base.records,
    healthFor,
    fallbackFor,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('scheduled native health stop and replacement cycle', () => {
  it('drains cleanup after stopping mid-cycle, preserves the committed first result, updates fallback after replacement, and isolates another tenant', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
    const harness = createMultiTenantScheduledHarness();
    const holdReached = deferred();
    const releaseHeld = deferred();
    let heldSignal: AbortSignal | undefined;
    let calls = 0;
    let holdCallNumber: number | undefined = 3;

    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls++;
      if (calls === holdCallNumber) {
        holdCallNumber = undefined;
        heldSignal = init.signal ?? undefined;
        holdReached.resolve();
        // Wait for explicit cleanup release before settling, even after abort fires.
        await releaseHeld.promise;
        throw new Error('synthetic transport aborted during cleanup');
      }
      const body = JSON.parse(String(init.body)) as { stream?: boolean; output_config?: unknown };
      if (body.stream) return streamResponse();
      return body.output_config ? structuredResponse() : plainResponse();
    });

    // Before any cycle, both tenants sharing the same references are unknown and ineligible.
    expect(harness.fallbackFor(scheduledTenantId, [second, first])).toEqual({
      outcome: 'no_candidate',
      rejected: [
        { reference: second, reason: 'unavailable' },
        { reference: first, reason: 'unavailable' },
      ],
    });
    expect(harness.fallbackFor(independentTenantId, [second, first])).toEqual({
      outcome: 'no_candidate',
      rejected: [
        { reference: second, reason: 'unavailable' },
        { reference: first, reason: 'unavailable' },
      ],
    });

    const firstSchedule = createRuntimeProbeSchedule({
      targets: scheduledReferences.map((reference) => ({ tenantId: scheduledTenantId, reference })),
      intervalMs: 1000,
      runtime: harness.runtime,
    });

    firstSchedule.start();
    await vi.advanceTimersByTimeAsync(0);
    await holdReached.promise;

    // First model has already committed; second model is waiting in transport.
    expect(calls).toBe(3);
    expect(harness.records).toHaveLength(1);
    expect(harness.records[0]).toMatchObject({
      tenantId: scheduledTenantId,
      input: { modelId: first.modelId, modelVersion: first.modelVersion, outcome: 'passed' },
    });
    const firstCommittedAt = harness.records[0]!.input.checkedAt;
    expect(harness.healthFor(scheduledTenantId, first)).toMatchObject({
      status: 'healthy',
      checkedAt: firstCommittedAt,
    });
    expect(harness.healthFor(scheduledTenantId, second)).toEqual({
      status: 'unknown',
      checkedAt: null,
      validUntil: null,
    });

    let drained = false;
    const stopFirst = firstSchedule.stop().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(heldSignal?.aborted).toBe(true);
    expect(drained).toBe(false);

    releaseHeld.resolve();
    await stopFirst;
    expect(drained).toBe(true);

    // Stopped timer must produce no late writes or extra transport calls.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(3);
    expect(harness.records).toHaveLength(1);
    expect(harness.healthFor(scheduledTenantId, first)).toMatchObject({
      status: 'healthy',
      checkedAt: firstCommittedAt,
    });
    expect(harness.healthFor(scheduledTenantId, second)).toEqual({
      status: 'unknown',
      checkedAt: null,
      validUntil: null,
    });

    // Before replacement: fallback skips the interrupted second model and picks the healthy first.
    expect(harness.fallbackFor(scheduledTenantId, [second, first])).toMatchObject({
      outcome: 'substituted',
      selected: first,
      providerFingerprint: anthropicFingerprint,
      rejected: [{ reference: second, reason: 'unavailable' }],
    });

    // Independent tenant sharing the same model references remains untouched and denied.
    expect(harness.healthFor(independentTenantId, first)).toEqual({
      status: 'unknown',
      checkedAt: null,
      validUntil: null,
    });
    expect(harness.healthFor(independentTenantId, second)).toEqual({
      status: 'unknown',
      checkedAt: null,
      validUntil: null,
    });
    expect(harness.fallbackFor(independentTenantId, [second, first])).toEqual({
      outcome: 'no_candidate',
      rejected: [
        { reference: second, reason: 'unavailable' },
        { reference: first, reason: 'unavailable' },
      ],
    });
    const beforeDeniedInvoke = calls;
    await expect(
      harness.runtime.invoke(independentTenantId, first, {
        promptCompatibility: 'plain-text/v1',
        messages: [{ role: 'user', content: 'synthetic cross-tenant admission' }],
      }),
    ).rejects.toMatchObject({ reason: 'unhealthy' });
    expect(calls).toBe(beforeDeniedInvoke);

    // Replacement schedule over the same runtime and registry completes both targets cleanly.
    const replacementSchedule = createRuntimeProbeSchedule({
      targets: scheduledReferences.map((reference) => ({ tenantId: scheduledTenantId, reference })),
      intervalMs: 1000,
      runtime: harness.runtime,
    });

    replacementSchedule.start();
    await vi.advanceTimersByTimeAsync(0);
    await replacementSchedule.stop();
    await vi.advanceTimersByTimeAsync(5000);

    // First model retained its earlier committed observation and gained the replacement result.
    expect(calls).toBe(7);
    expect(
      harness.records.map(({ tenantId, input }) => ({
        tenantId,
        modelId: input.modelId,
        modelVersion: input.modelVersion,
        outcome: input.outcome,
      })),
    ).toEqual([
      {
        tenantId: scheduledTenantId,
        modelId: first.modelId,
        modelVersion: first.modelVersion,
        outcome: 'passed',
      },
      {
        tenantId: scheduledTenantId,
        modelId: first.modelId,
        modelVersion: first.modelVersion,
        outcome: 'passed',
      },
      {
        tenantId: scheduledTenantId,
        modelId: second.modelId,
        modelVersion: second.modelVersion,
        outcome: 'passed',
      },
    ]);
    expect(harness.records[0]!.input.checkedAt).toBe(firstCommittedAt);
    expect(harness.healthFor(scheduledTenantId, first)).toMatchObject({ status: 'healthy' });
    expect(harness.healthFor(scheduledTenantId, second)).toMatchObject({ status: 'healthy' });

    // After replacement: the preferred second model is now eligible and selected.
    expect(harness.fallbackFor(scheduledTenantId, [second, first])).toMatchObject({
      outcome: 'substituted',
      selected: second,
      providerFingerprint: anthropicFingerprint,
      rejected: [],
    });

    // Independent tenant still has no observations, unknown health, and no fallback eligibility.
    expect(harness.records.filter((r) => r.tenantId === independentTenantId)).toHaveLength(0);
    expect(harness.healthFor(independentTenantId, first)).toEqual({
      status: 'unknown',
      checkedAt: null,
      validUntil: null,
    });
    expect(harness.healthFor(independentTenantId, second)).toEqual({
      status: 'unknown',
      checkedAt: null,
      validUntil: null,
    });
    expect(harness.fallbackFor(independentTenantId, [second, first])).toEqual({
      outcome: 'no_candidate',
      rejected: [
        { reference: second, reason: 'unavailable' },
        { reference: first, reason: 'unavailable' },
      ],
    });
  });

  it('does not fabricate success or persist a late write when an interrupted transport resolves with a valid response', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
    const harness = createMultiTenantScheduledHarness();
    const holdReached = deferred();
    const releaseHeld = deferred();
    let heldSignal: AbortSignal | undefined;
    let calls = 0;
    let holdCallNumber: number | undefined = 3;

    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls++;
      if (calls === holdCallNumber) {
        holdCallNumber = undefined;
        heldSignal = init.signal ?? undefined;
        holdReached.resolve();
        // Simulate a late 200 OK arriving after the caller has already stopped the schedule.
        await releaseHeld.promise;
        return structuredResponse();
      }
      const body = JSON.parse(String(init.body)) as { stream?: boolean; output_config?: unknown };
      if (body.stream) return streamResponse();
      return body.output_config ? structuredResponse() : plainResponse();
    });

    const firstSchedule = createRuntimeProbeSchedule({
      targets: scheduledReferences.map((reference) => ({ tenantId: scheduledTenantId, reference })),
      intervalMs: 1000,
      runtime: harness.runtime,
    });

    firstSchedule.start();
    await vi.advanceTimersByTimeAsync(0);
    await holdReached.promise;

    const firstCommittedAt = harness.records[0]!.input.checkedAt;
    let drained = false;
    const stopFirst = firstSchedule.stop().then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(heldSignal?.aborted).toBe(true);
    expect(drained).toBe(false);

    releaseHeld.resolve();
    await stopFirst;
    expect(drained).toBe(true);

    // Neither the late valid response nor elapsed timer intervals may record health for the stopped cycle.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(3);
    expect(harness.records).toHaveLength(1);
    expect(harness.healthFor(scheduledTenantId, first)).toMatchObject({
      status: 'healthy',
      checkedAt: firstCommittedAt,
    });
    expect(harness.healthFor(scheduledTenantId, second)).toEqual({
      status: 'unknown',
      checkedAt: null,
      validUntil: null,
    });
    expect(harness.fallbackFor(scheduledTenantId, [second, first])).toMatchObject({
      outcome: 'substituted',
      selected: first,
      rejected: [{ reference: second, reason: 'unavailable' }],
    });

    // A replacement schedule over the same runtime succeeds without interference from the stopped one.
    const replacementSchedule = createRuntimeProbeSchedule({
      targets: scheduledReferences.map((reference) => ({ tenantId: scheduledTenantId, reference })),
      intervalMs: 1000,
      runtime: harness.runtime,
    });

    replacementSchedule.start();
    await vi.advanceTimersByTimeAsync(0);
    await replacementSchedule.stop();
    await vi.advanceTimersByTimeAsync(5000);

    expect(calls).toBe(7);
    expect(harness.records).toHaveLength(3);
    expect(harness.healthFor(scheduledTenantId, second)).toMatchObject({ status: 'healthy' });
    expect(harness.fallbackFor(scheduledTenantId, [second, first])).toMatchObject({
      outcome: 'substituted',
      selected: second,
      rejected: [],
    });
    expect(harness.records.filter((r) => r.tenantId === independentTenantId)).toHaveLength(0);
  });
});
