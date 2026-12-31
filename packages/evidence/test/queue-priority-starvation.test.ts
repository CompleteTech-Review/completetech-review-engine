import { describe, expect, it } from 'vitest';
import {
  compareQueuePriorityStarvation,
  type QueuePriorityProducer,
} from '../src/queue-priority-starvation.js';

const producer = (
  id: string,
  rate: number | undefined,
  file = `${id}.yaml`,
  unit = 'requests/second',
): QueuePriorityProducer => ({
  id,
  ...(rate === undefined ? {} : { sustainedArrivalBound: rate }),
  unit,
  file,
  line: 4,
});
const queue = (
  id: string,
  classes: readonly {
    name: string;
    priority: number;
    producers: ReturnType<typeof producer>[];
  }[],
  serviceCapacity = 10,
  unit = 'requests/second',
  scheduling: 'strict-priority' | 'fair' = 'strict-priority',
) => ({ id, scheduling, serviceCapacity, unit, classes });
const cls = (name: string, priority: number, ...producers: ReturnType<typeof producer>[]) => ({
  name,
  priority,
  producers,
});

describe('compareQueuePriorityStarvation', () => {
  it('detects lower-class loss after a priority reorder with unchanged aggregate arrival', () => {
    const before = queue('orders', [
      cls('gold', 1, producer('g', 7)),
      cls('bulk', 2, producer('b', 4)),
    ]);
    const after = queue('orders', [
      cls('bulk', 1, producer('b', 4)),
      cls('gold', 2, producer('g', 7)),
    ]);
    const result = compareQueuePriorityStarvation({ base: [before], head: [after] });
    expect(result.findings).toEqual([
      expect.objectContaining({
        queueId: 'orders',
        className: 'gold',
        unmetDemand: 1,
      }),
    ]);
    expect(result.findings[0]?.unmetDemand).toBe(1);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('reports a newly unmet lower class, contributors, and source locations across producers', () => {
    const before = queue('q', [
      cls('urgent', 1, producer('u', 4)),
      cls('batch', 2, producer('b1', 2), producer('b2', 2)),
    ]);
    const after = queue('q', [
      cls('urgent', 1, producer('u', 7)),
      cls('batch', 2, producer('b1', 2), producer('b2', 2)),
    ]);
    const result = compareQueuePriorityStarvation({ base: [before], head: [after] });
    expect(result.findings).toEqual([
      expect.objectContaining({
        className: 'batch',
        unmetDemand: 1,
        contributingClasses: [expect.objectContaining({ className: 'urgent', file: 'u.yaml' })],
        sourceLocations: [
          expect.objectContaining({ file: 'b1.yaml' }),
          expect.objectContaining({ file: 'b2.yaml' }),
        ],
      }),
    ]);
  });

  it('reports only the increase when a class was already partly unmet in the base', () => {
    const before = queue('q', [
      cls('top', 1, producer('top', 8)),
      cls('low', 2, producer('low', 5)),
    ]);
    const after = queue('q', [
      cls('top', 1, producer('top', 9)),
      cls('low', 2, producer('low', 5)),
    ]);

    const result = compareQueuePriorityStarvation({ base: [before], head: [after] });

    expect(result.findings).toEqual([
      expect.objectContaining({
        className: 'low',
        declaredDemand: 5,
        unmetDemand: 1,
      }),
    ]);
  });

  it('treats equality at capacity as served and isolates queues with matching class names', () => {
    const queues = [
      queue('a', [cls('shared', 1, producer('a1', 10))]),
      queue('b', [cls('shared', 1, producer('b1', 12))]),
    ];
    const result = compareQueuePriorityStarvation({ base: queues, head: queues });
    expect(result.findings).toEqual([]);
    expect(result.inconclusiveQueueIds).toEqual([]);
    const exact = queue('exact', [
      cls('top', 1, producer('top', 6)),
      cls('lower', 2, producer('lower', 4)),
    ]);
    expect(compareQueuePriorityStarvation({ base: [], head: [exact] }).findings).toEqual([]);
  });

  it('marks missing rates and fair scheduling inconclusive', () => {
    const missingRate = queue('missing', [cls('low', 1, producer('p', undefined))]);
    const fair = queue('fair', [cls('low', 1, producer('f', 1))], 10, 'requests/second', 'fair');
    const result = compareQueuePriorityStarvation({ base: [], head: [missingRate, fair] });
    expect(result.inconclusiveQueueIds).toEqual(['fair', 'missing']);
    expect(result.findings).toEqual([]);
  });

  it('rejects invalid or incomparable declared rates', () => {
    const mismatched = queue('q', [cls('low', 1, producer('p', 1, 'p.yaml', 'bytes/second'))]);
    expect(
      compareQueuePriorityStarvation({ base: [], head: [mismatched] }).inconclusiveQueueIds,
    ).toEqual(['q']);
  });

  it('marks a queue inconclusive when its unit changes between revisions', () => {
    const base = queue(
      'q',
      [cls('gold', 1, producer('g', 7)), cls('bulk', 2, producer('b', 4))],
      10,
      'requests/second',
    );
    const equivalentHead = queue(
      'q',
      [
        cls('gold', 1, producer('g', 420, 'g.yaml', 'requests/minute')),
        cls('bulk', 2, producer('b', 240, 'b.yaml', 'requests/minute')),
      ],
      600,
      'requests/minute',
    );
    const result = compareQueuePriorityStarvation({ base: [base], head: [equivalentHead] });

    expect(result.findings).toEqual([]);
    expect(result.inconclusiveQueueIds).toEqual(['q']);

    const increasedHead = queue(
      'q',
      [cls('bulk', 1, producer('b', 2, 'b.yaml', 'requests/second'))],
      0,
      'requests/second',
    );
    const increasedResult = compareQueuePriorityStarvation({
      base: [
        queue(
          'q',
          [cls('bulk', 1, producer('b', 160, 'b.yaml', 'requests/minute'))],
          100,
          'requests/minute',
        ),
      ],
      head: [increasedHead],
    });

    expect(increasedResult.findings).toEqual([]);
    expect(increasedResult.inconclusiveQueueIds).toEqual(['q']);
  });
});
