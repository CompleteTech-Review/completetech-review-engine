import { describe, expect, it } from 'vitest';
import {
  QUEUE_RETRY_PRIORITY_INVERSION_VERSION,
  compareQueueRetryPriorityInversion,
  type QueueRetryPriorityQueueConfig,
  type QueueRetryPrioritySnapshot,
  type QueueRetryRoute,
} from '../src/queue-retry-priority-inversion.js';

const queue = (
  id: string,
  priorities: Readonly<Record<string, number>> | undefined,
  options: Partial<Omit<QueueRetryPriorityQueueConfig, 'id' | 'priorities'>> = {},
): QueueRetryPriorityQueueConfig => ({
  id,
  scheduling: options.scheduling ?? 'strict-priority',
  priorityOrder: options.priorityOrder ?? 'lower-is-higher',
  ...(priorities === undefined ? {} : { priorities }),
  ...(options.source === undefined ? {} : { source: options.source }),
});

const route = (
  id: string,
  sourceQueueId: string,
  sourceClass: string,
  targetQueueId: string,
  targetClass: string,
  source?: { readonly file: string; readonly line?: number },
): QueueRetryRoute => ({
  id,
  sourceQueueId,
  sourceClass,
  targetQueueId,
  targetClass,
  ...(source === undefined ? {} : { source }),
});

const snap = (
  queues: readonly QueueRetryPriorityQueueConfig[],
  routes: readonly QueueRetryRoute[],
): QueueRetryPrioritySnapshot => ({ queues, routes });

describe('compareQueueRetryPriorityInversion', () => {
  it('detects a retry route moving ahead of previously higher-priority fresh work across multiple tiers', () => {
    const base = snap(
      [
        queue('ingest', { bulk: 3, critical: 0, normal: 2, urgent: 1 }),
        queue(
          'workers',
          { bulk: 3, critical: 0, normal: 2, urgent: 1 },
          { source: { file: 'workers.yaml', line: 12 } },
        ),
      ],
      [route('retry-bulk', 'ingest', 'bulk', 'workers', 'bulk', { file: 'retry.yaml', line: 4 })],
    );
    const head = snap(
      [
        queue('ingest', { bulk: 3, critical: 0, normal: 2, urgent: 1 }),
        queue(
          'workers',
          { bulk: 3, critical: 0, normal: 2, urgent: 1 },
          { source: { file: 'workers.yaml', line: 12 } },
        ),
      ],
      [route('retry-bulk', 'ingest', 'bulk', 'workers', 'urgent', { file: 'retry.yaml', line: 7 })],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.validatorVersion).toBe(QUEUE_RETRY_PRIORITY_INVERSION_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.inconclusiveRoutes).toEqual([]);
    expect(result.equalPriorityRouteIds).toEqual([]);
    expect(result.findings).toEqual([
      {
        routeId: 'retry-bulk',
        sourceQueueId: 'ingest',
        sourceClass: 'bulk',
        targetQueueId: 'workers',
        baseTargetClass: 'bulk',
        headTargetClass: 'urgent',
        crossedClasses: ['normal'],
        equalPriorityClasses: ['urgent'],
        evidenceLevel: 'model_inferred',
        sourceLocations: [
          { file: 'retry.yaml', line: 7 },
          { file: 'workers.yaml', line: 12 },
        ],
      },
    ]);
  });

  it('supports reversed numeric priority conventions (higher-is-higher)', () => {
    const base = snap(
      [
        queue(
          'jobs',
          { background: 10, critical: 40, interactive: 30, standard: 20 },
          { priorityOrder: 'higher-is-higher' },
        ),
      ],
      [route('r1', 'jobs', 'background', 'jobs', 'background')],
    );
    const head = snap(
      [
        queue(
          'jobs',
          { background: 10, critical: 40, interactive: 30, standard: 20 },
          { priorityOrder: 'higher-is-higher' },
        ),
      ],
      [route('r1', 'jobs', 'background', 'jobs', 'critical')],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.inconclusiveRoutes).toEqual([]);
    expect(result.findings).toEqual([
      expect.objectContaining({
        routeId: 'r1',
        sourceQueueId: 'jobs',
        targetQueueId: 'jobs',
        baseTargetClass: 'background',
        headTargetClass: 'critical',
        crossedClasses: ['interactive', 'standard'],
        equalPriorityClasses: ['critical'],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('detects inversion when priority maps reorder while the route stays unchanged', () => {
    const base = snap(
      [queue('jobs', { high: 1, low: 3, medium: 2 })],
      [route('r1', 'jobs', 'low', 'jobs', 'low')],
    );
    const head = snap(
      [queue('jobs', { high: 2, low: 0, medium: 1 })],
      [route('r1', 'jobs', 'low', 'jobs', 'low')],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([
      expect.objectContaining({
        routeId: 'r1',
        crossedClasses: ['high', 'medium'],
        equalPriorityClasses: [],
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('distinguishes equal priorities from proven strict ordering changes', () => {
    const base = snap(
      [queue('jobs', { bulk: 3, normal: 2, urgent: 1 })],
      [route('r-tie', 'jobs', 'bulk', 'jobs', 'bulk')],
    );
    const head = snap(
      [queue('jobs', { bulk: 3, normal: 2, urgent: 1 })],
      [route('r-tie', 'jobs', 'bulk', 'jobs', 'normal')],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.inconclusiveRoutes).toEqual([]);
    expect(result.equalPriorityRouteIds).toEqual(['r-tie']);
  });

  it('reports unknown and non-strict scheduling disciplines as inconclusive', () => {
    const base = snap(
      [
        queue('q-unknown', { high: 1, low: 3, medium: 2 }, { scheduling: 'unknown' }),
        queue('q-fair', { high: 1, low: 3, medium: 2 }, { scheduling: 'fair' }),
        queue('q-order', { high: 1, low: 3, medium: 2 }, { priorityOrder: 'unknown' }),
      ],
      [
        route('r-unknown', 'q-unknown', 'low', 'q-unknown', 'low'),
        route('r-fair', 'q-fair', 'low', 'q-fair', 'low'),
        route('r-order', 'q-order', 'low', 'q-order', 'low'),
      ],
    );
    const head = snap(
      [
        queue('q-unknown', { high: 1, low: 3, medium: 2 }, { scheduling: 'unknown' }),
        queue('q-fair', { high: 1, low: 3, medium: 2 }, { scheduling: 'fair' }),
        queue('q-order', { high: 1, low: 3, medium: 2 }, { priorityOrder: 'unknown' }),
      ],
      [
        route('r-unknown', 'q-unknown', 'low', 'q-unknown', 'high'),
        route('r-fair', 'q-fair', 'low', 'q-fair', 'high'),
        route('r-order', 'q-order', 'low', 'q-order', 'high'),
      ],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.equalPriorityRouteIds).toEqual([]);
    expect(result.inconclusiveRoutes).toEqual([
      expect.objectContaining({ routeId: 'r-fair', reason: 'non-strict-scheduling' }),
      expect.objectContaining({ routeId: 'r-order', reason: 'unknown-priority-order' }),
      expect.objectContaining({ routeId: 'r-unknown', reason: 'unknown-scheduling' }),
    ]);
  });

  it('isolates unrelated queues that reuse the same class names', () => {
    const base = snap(
      [
        queue('alpha', { high: 1, low: 3, medium: 2 }),
        queue('beta', { high: 1, low: 3, medium: 2 }),
      ],
      [
        route('alpha-retry', 'alpha', 'low', 'alpha', 'low'),
        route('beta-retry', 'beta', 'low', 'beta', 'low'),
      ],
    );
    const head = snap(
      [
        queue('alpha', { high: 3, low: 0, medium: 2 }),
        queue('beta', { high: 1, low: 3, medium: 2 }),
      ],
      [
        route('alpha-retry', 'alpha', 'low', 'alpha', 'low'),
        route('beta-retry', 'beta', 'low', 'beta', 'low'),
      ],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([
      expect.objectContaining({
        routeId: 'alpha-retry',
        sourceQueueId: 'alpha',
        targetQueueId: 'alpha',
        crossedClasses: ['high', 'medium'],
      }),
    ]);
    expect(result.inconclusiveRoutes).toEqual([]);
  });

  it('produces no finding for a route returning to the same class with unchanged ordering', () => {
    const base = snap(
      [queue('jobs', { high: 1, low: 3, medium: 2 })],
      [route('same-class', 'jobs', 'low', 'jobs', 'low')],
    );
    const head = snap(
      [queue('jobs', { high: 1, low: 3, medium: 2 })],
      [route('same-class', 'jobs', 'low', 'jobs', 'low')],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.equalPriorityRouteIds).toEqual([]);
    expect(result.inconclusiveRoutes).toEqual([]);
  });

  it('marks missing priority maps and missing class priorities inconclusive', () => {
    const base = snap(
      [queue('no-map', undefined), queue('partial', { high: 1, medium: 2 })],
      [
        route('r-no-map', 'no-map', 'low', 'no-map', 'low'),
        route('r-partial', 'partial', 'low', 'partial', 'low'),
      ],
    );
    const head = snap(
      [queue('no-map', { high: 1, low: 3 }), queue('partial', { high: 1, medium: 2 })],
      [
        route('r-no-map', 'no-map', 'low', 'no-map', 'high'),
        route('r-partial', 'partial', 'low', 'partial', 'high'),
      ],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.inconclusiveRoutes).toEqual([
      expect.objectContaining({ routeId: 'r-no-map', reason: 'missing-priority-map' }),
      expect.objectContaining({ routeId: 'r-partial', reason: 'missing-class-priority' }),
    ]);
  });

  it('marks routes inconclusive when base route, target queue, or target queue identity is missing/changed', () => {
    const base = snap(
      [queue('q1', { high: 1, low: 3, medium: 2 }), queue('q2', { high: 1, low: 3, medium: 2 })],
      [route('moved', 'q1', 'low', 'q1', 'low'), route('missing-q', 'q1', 'low', 'q3', 'low')],
    );
    const head = snap(
      [queue('q1', { high: 1, low: 3, medium: 2 }), queue('q2', { high: 1, low: 3, medium: 2 })],
      [
        route('moved', 'q1', 'low', 'q2', 'high'),
        route('added', 'q1', 'low', 'q1', 'high'),
        route('missing-q', 'q1', 'low', 'q3', 'high'),
      ],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.inconclusiveRoutes).toEqual([
      expect.objectContaining({ routeId: 'added', reason: 'missing-base-route' }),
      expect.objectContaining({ routeId: 'missing-q', reason: 'missing-target-queue' }),
      expect.objectContaining({ routeId: 'moved', reason: 'target-queue-changed' }),
    ]);
  });

  it('rejects invalid input shapes and duplicate identities', () => {
    expect(() =>
      compareQueueRetryPriorityInversion({
        base: snap([queue('dup', { a: 1 }), queue('dup', { a: 2 })], []),
        head: snap([], []),
      }),
    ).toThrow('invalid queue retry priority inversion input');

    expect(() =>
      compareQueueRetryPriorityInversion({
        base: snap(
          [queue('q', { a: 1 })],
          [route('r', 'q', 'a', 'q', 'a'), route('r', 'q', 'a', 'q', 'a')],
        ),
        head: snap([queue('q', { a: 1 })], []),
      }),
    ).toThrow('invalid queue retry priority inversion input');

    expect(() =>
      compareQueueRetryPriorityInversion({
        base: snap([queue('q', { a: Number.NaN })], []),
        head: snap([queue('q', { a: 1 })], []),
      }),
    ).toThrow('invalid queue retry priority inversion input');
  });

  it('ignores prototype property names when looking up class priorities', () => {
    const base = snap(
      [queue('q', { high: 1, low: 3 })],
      [route('r-proto', 'q', 'low', 'q', 'constructor')],
    );
    const head = snap(
      [queue('q', { high: 1, low: 3 })],
      [route('r-proto', 'q', 'low', 'q', 'high')],
    );

    const result = compareQueueRetryPriorityInversion({ base, head });

    expect(result.findings).toEqual([]);
    expect(result.inconclusiveRoutes).toEqual([
      expect.objectContaining({ routeId: 'r-proto', reason: 'missing-class-priority' }),
    ]);
  });
});
