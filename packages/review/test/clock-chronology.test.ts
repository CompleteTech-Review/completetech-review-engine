import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FindingLifecycleSchema,
  applyPublicationSignal,
  startFindingLifecycle,
  transitionFindingLifecycle,
} from '@ctr/core';
import {
  MOCK_AGENT,
  MockModelGateway,
  composeConsolidatedReview,
  renderDryRunPayload,
  runMockReview,
  type MockGatewayResponse,
  type ReviewInput,
} from '../src/index.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const HEAD_SHA = 'b'.repeat(40);
const BASE_TIME = '2026-11-19T10:00:00.000Z';
const BACKWARD_TIME = '2026-11-19T09:59:57.500Z';
const FORWARD_TIME = '2026-11-19T10:00:02.500Z';

function baseInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    tenantId: 'tenant-clock',
    repository: 'CompleteTech-Review/sandbox',
    pullRequestNumber: 1242,
    headSha: HEAD_SHA,
    files: [{ path: 'src/eval.ts', content: 'export const run = (v: string) => eval(v);\n' }],
    ...overrides,
  };
}

class TwoConfirmedGateway extends MockModelGateway {
  override async complete(): Promise<MockGatewayResponse> {
    const make = (id: string, line: number) => ({
      id,
      fingerprint: id,
      agentId: MOCK_AGENT.key,
      title: `Finding ${id}`,
      body: `Confirmed finding ${id}.`,
      severity: 'high' as const,
      evidenceLevel: 'static_tool' as const,
      confidence: 0.95,
      file: 'src/eval.ts',
      line,
      status: 'open' as const,
      headSha: HEAD_SHA,
    });
    return {
      findings: [make('finding-early', 1), make('finding-late', 1)],
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

/**
 * Temporarily replace `globalThis.Date` so each `new Date()` (with no arguments)
 * yields timestamps from `sequence` (holding on the last entry once exhausted).
 * Explicit `new Date(arg)` and `Date.parse(...)` continue to work normally.
 */
function withSteppingClock<T>(sequence: readonly string[], run: () => Promise<T>): Promise<T> {
  const RealDate = globalThis.Date;
  let index = 0;

  class SteppingDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) {
        const next = sequence[Math.min(index, sequence.length - 1)]!;
        index += 1;
        super(next);
        return;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      super(...(args as [any]));
    }

    static override now(): number {
      const next = sequence[Math.min(index, sequence.length - 1)]!;
      index += 1;
      return RealDate.parse(next);
    }
  }

  globalThis.Date = SteppingDate as DateConstructor;
  return run().finally(() => {
    globalThis.Date = RealDate;
  });
}

describe('dry-run publication and assessment clock chronology (#1242)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    { label: 'backward (-2.5s)', composeTime: BACKWARD_TIME, expectedOccurredAt: BASE_TIME },
    { label: 'equal (0s)', composeTime: BASE_TIME, expectedOccurredAt: BASE_TIME },
    { label: 'forward (+2.5s)', composeTime: FORWARD_TIME, expectedOccurredAt: FORWARD_TIME },
  ])(
    'keeps dry-run publication plans chronological for $label clock adjustment',
    async ({ composeTime, expectedOccurredAt }) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(BASE_TIME));

      const result = await runMockReview(baseInput());
      const originalEvents = structuredClone(result.lifecycles);
      const confirmed = result.lifecycles.filter((lifecycle) => lifecycle.state === 'confirmed');
      expect(confirmed.length).toBeGreaterThan(0);

      vi.setSystemTime(new Date(composeTime));
      const context = syntheticDiffContext(result);
      const composed = composeConsolidatedReview(result, context);
      const rendered = renderDryRunPayload(result, context);

      for (const payload of [composed, rendered]) {
        expect(payload.dryRun).toBe(true);
        expect(payload.writes).toEqual([]);
        expect(payload.lifecycleEvents).toHaveLength(confirmed.length);

        for (const lifecycle of confirmed) {
          const planned = payload.lifecycleEvents.find(
            (event) => event.findingId === lifecycle.findingId,
          );
          expect(planned).toBeDefined();
          expect(planned?.eventType).toBe('published');
          expect(planned?.toState).toBe('published');
          expect(planned?.occurredAt).toBe(expectedOccurredAt);

          // Appending the planned event to the original history must satisfy shared chronology.
          const merged = FindingLifecycleSchema.parse({
            ...lifecycle,
            state: 'published',
            events: [...lifecycle.events, planned!],
          });
          expect(merged.events[merged.events.length - 1]?.occurredAt).toBe(expectedOccurredAt);
        }
      }

      // Original lifecycle history must remain completely unmutated.
      expect(result.lifecycles).toEqual(originalEvents);
    },
  );

  it('clamps each confirmed finding independently to max(now, latestExistingEventTimestamp)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-19T10:00:00.000Z'));

    const result = await runMockReview(baseInput(), new TwoConfirmedGateway());
    const earlyAt = '2026-11-19T09:59:55.000Z';
    const midNow = '2026-11-19T10:00:00.000Z';
    const lateAt = '2026-11-19T10:00:05.000Z';

    const makeConfirmed = (findingId: string, occurredAt: string) => {
      let lc = startFindingLifecycle({
        findingId,
        actorType: 'agent',
        actorId: MOCK_AGENT.key,
        occurredAt,
      });
      lc = transitionFindingLifecycle(lc, {
        to: 'verification',
        actorType: 'agent',
        actorId: MOCK_AGENT.key,
        occurredAt,
      });
      return transitionFindingLifecycle(lc, {
        to: 'confirmed',
        actorType: 'agent',
        actorId: 'policy',
        occurredAt,
      });
    };

    const mixedResult = {
      ...result,
      lifecycles: [makeConfirmed('finding-early', earlyAt), makeConfirmed('finding-late', lateAt)],
    };

    vi.setSystemTime(new Date(midNow));
    const payload = composeConsolidatedReview(mixedResult, syntheticDiffContext(mixedResult));
    expect(payload.writes).toEqual([]);
    expect(payload.lifecycleEvents).toHaveLength(2);
    expect(
      payload.lifecycleEvents.find((event) => event.findingId === 'finding-early')?.occurredAt,
    ).toBe(midNow);
    expect(
      payload.lifecycleEvents.find((event) => event.findingId === 'finding-late')?.occurredAt,
    ).toBe(lateAt);
  });

  it('preserves shared chronology validation for corrupt histories and explicit backdated publication signals', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(BASE_TIME));

    const result = await runMockReview(baseInput());
    const confirmed = result.lifecycles[0]!;

    // Explicit backdated signal on shared helper still fails closed.
    expect(() =>
      applyPublicationSignal(confirmed, {
        published: true,
        actorType: 'github_app',
        actorId: 'ctr-app',
        occurredAt: BACKWARD_TIME,
      }),
    ).toThrow(/event timestamps must be non-decreasing/);

    // Pre-existing out-of-order lifecycle still fails closed inside composeConsolidatedReview.
    const corrupt = {
      ...result,
      lifecycles: [
        {
          ...confirmed,
          events: confirmed.events.map((event, index) =>
            index === 1 ? { ...event, occurredAt: BACKWARD_TIME } : event,
          ),
        },
      ],
    };
    expect(() => composeConsolidatedReview(corrupt, syntheticDiffContext(corrupt))).toThrow(
      /event timestamps must be non-decreasing/,
    );
  });

  it.each([
    {
      label: 'backward (-2.5s) between detection and verification',
      sequence: [BASE_TIME, BASE_TIME, BACKWARD_TIME],
    },
    {
      label: 'backward (-2.5s) before vote disagreement',
      sequence: [BASE_TIME, BASE_TIME, BASE_TIME, BASE_TIME, BASE_TIME, BACKWARD_TIME],
    },
    {
      label: 'equal (0s) mid-assessment',
      sequence: [BASE_TIME, BASE_TIME],
    },
    {
      label: 'forward (+2.5s) mid-assessment',
      sequence: [BASE_TIME, BASE_TIME, FORWARD_TIME],
    },
  ])(
    'keeps generated assessment lifecycle transitions (including vote disagreement) chronological on $label',
    async ({ sequence }) => {
      // First get the deterministic finding ID at fixed time so we can attach a disagreeing vote.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(BASE_TIME));
      const probe = await runMockReview(baseInput());
      const findingId = probe.findings[0]!.id;
      vi.useRealTimers();

      // Step the clock between every Date read inside runMockReview, including across
      // detected -> verification -> confirmed -> vote disagreement (disputed).
      const result = await withSteppingClock(sequence, () =>
        runMockReview(
          baseInput({
            votes: [
              {
                findingId,
                agentId: 'second-model',
                vote: 'disagree',
                confidence: 0.7,
              },
            ],
          }),
        ),
      );

      expect(result.lifecycles.length).toBeGreaterThanOrEqual(1);
      for (const rawLifecycle of result.lifecycles) {
        const parsed = FindingLifecycleSchema.parse(rawLifecycle);
        // Every generated transition of the single assessment shares one sampled timestamp.
        expect(new Set(parsed.events.map((event) => event.occurredAt)).size).toBe(1);
      }
      const disputed = FindingLifecycleSchema.parse(
        result.lifecycles.find((lc) => lc.findingId === findingId),
      );
      expect(disputed.state).toBe('disputed');
      expect(disputed.events.map((event) => event.toState)).toEqual([
        'detected',
        'verification',
        'confirmed',
        'disputed',
      ]);
    },
  );

  it('keeps rejecting explicitly backdated external feedback and consensus signals while preserving explicit forward timestamps', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(BASE_TIME));

    const probe = await runMockReview(baseInput());
    const findingId = probe.findings[0]!.id;

    await expect(
      runMockReview(
        baseInput({
          feedbackSignals: [
            {
              findingId,
              signal: 'resolve',
              actorType: 'user',
              actorId: 'reviewer-1',
              occurredAt: BACKWARD_TIME,
            },
          ],
        }),
      ),
    ).rejects.toThrow(/event timestamps must be non-decreasing/);

    await expect(
      runMockReview(
        baseInput({
          consensusSignals: [
            {
              findingId,
              outcome: 'inconclusive',
              actorType: 'agent',
              actorId: 'consensus',
              occurredAt: BACKWARD_TIME,
            },
          ],
        }),
      ),
    ).rejects.toThrow(/event timestamps must be non-decreasing/);

    const resolved = await runMockReview(
      baseInput({
        feedbackSignals: [
          {
            findingId,
            signal: 'resolve',
            actorType: 'user',
            actorId: 'reviewer-1',
            occurredAt: FORWARD_TIME,
          },
        ],
      }),
    );
    const events = resolved.lifecycles[0]!.events;
    expect(events[events.length - 1]?.toState).toBe('resolved');
    expect(events[events.length - 1]?.occurredAt).toBe(FORWARD_TIME);
  });
});
