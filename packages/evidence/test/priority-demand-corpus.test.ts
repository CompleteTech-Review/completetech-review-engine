import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareQueuePriorityStarvation,
  QUEUE_PRIORITY_STARVATION_VERSION,
  type CompareQueuePriorityStarvationInput,
  type QueuePriorityConfiguration,
  type QueuePriorityStarvationFinding as Finding,
} from '../src/queue-priority-starvation.js';

interface CorpusCase {
  id: string;
  category: 'scored' | 'inconclusive';
  input: CompareQueuePriorityStarvationInput;
  expected: Finding[];
  expectedInconclusiveQueueIds: string[];
}

const path = new URL(
  '../../../fixtures/evaluation/priority-demand-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };

function score(expected: readonly Finding[], actual: readonly Finding[]) {
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function metrics({ truePositives, extras, misses }: ReturnType<typeof score>) {
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function queueTotals(queues: readonly QueuePriorityConfiguration[]) {
  return Object.fromEntries(
    queues.map(({ id, unit, serviceCapacity, classes }) => {
      const demand = classes
        .flatMap(({ producers }) => producers)
        .reduce((sum, producer) => sum + producer.sustainedArrivalBound!, 0);
      return [id, { unit, serviceCapacity, demand }];
    }),
  );
}

function reverseOrder(queues: readonly QueuePriorityConfiguration[]) {
  return [...queues].reverse().map((queue) => ({
    ...queue,
    classes: [...queue.classes].reverse().map((item) => ({
      ...item,
      producers: [...item.producers].reverse(),
    })),
  }));
}

describe('ScaleArchitect priority demand corpus v1', () => {
  it('pins the version and the unique scored and inconclusive case IDs', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    const idsFor = (category: CorpusCase['category']) =>
      corpus.cases
        .filter((item) => item.category === category)
        .map(({ id }) => id)
        .sort();
    expect(idsFor('scored')).toEqual([
      'exact-capacity',
      'multiple-producers',
      'partially-unmet-baseline',
      'priority-reorder',
      'shared-class-names',
    ]);
    expect(idsFor('inconclusive')).toEqual(['unknown-arrival-bounds']);
    expect(ids).toHaveLength(6);
  });

  it('scores complete findings once per case and accounts for unknown bounds separately', () => {
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let inconclusiveQueues = 0;
    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.input);
      const result = compareQueuePriorityStarvation(item.input);
      expect(item.input, item.id).toEqual(snapshot);
      expect(result.validatorVersion, item.id).toBe(QUEUE_PRIORITY_STARVATION_VERSION);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(result.inconclusiveQueueIds, item.id).toEqual(item.expectedInconclusiveQueueIds);
      if (item.category === 'inconclusive') {
        expect(item.expected).toEqual([]);
        expect(result.findings, item.id).toEqual([]);
        inconclusiveQueues += result.inconclusiveQueueIds.length;
        continue;
      }

      expect(result.inconclusiveQueueIds, item.id).toEqual([]);
      expect(queueTotals(item.input.head), item.id).toEqual(queueTotals(item.input.base));
      const counts = score(item.expected, result.findings);
      expect(counts, item.id).toEqual({
        truePositives: item.expected.length,
        extras: 0,
        misses: 0,
      });
      totals.truePositives += counts.truePositives;
      totals.extras += counts.extras;
      totals.misses += counts.misses;
    }

    expect(metrics(totals)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(inconclusiveQueues).toBe(2);
  });

  it.each(corpus.cases)(
    'preserves $id when queues, classes and producers are reversed',
    ({ input }) => {
      const reordered = { base: reverseOrder(input.base), head: reverseOrder(input.head) };
      expect(compareQueuePriorityStarvation(reordered)).toEqual(
        compareQueuePriorityStarvation(input),
      );
    },
  );

  it('counts a wrong contributing line as a miss and an extra, and consumes each match once', () => {
    const item = corpus.cases.find(({ id }) => id === 'multiple-producers')!;
    const actual = compareQueuePriorityStarvation(item.input).findings;
    const label = item.expected[0]!;
    const wrong = {
      ...label,
      contributingClasses: label.contributingClasses.map((source, index) =>
        index === 1 ? { ...source, line: source.line! + 1 } : source,
      ),
    };
    expect(metrics(score([wrong], actual))).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([label], [...actual, ...actual])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
    });
    expect(score([label, label], actual)).toEqual({ truePositives: 1, extras: 0, misses: 1 });
  });
});
