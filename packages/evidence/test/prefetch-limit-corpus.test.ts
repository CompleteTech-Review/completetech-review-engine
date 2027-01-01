import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  reviewQueueConsumerPrefetch,
  type DerivedMaximum,
  type QueueConsumerPrefetchObservation,
} from '../src/queue-consumer-prefetch.js';

interface ExpectedObservation {
  code: string;
  queue: { scope: string; name: string };
  consumer: { group: string; name: string };
  replica: string;
  revision: string;
  file: string;
  line?: number;
  headSha: string;
  evidenceLevel: 'model_inferred';
  beforeDerivedMaximum?: DerivedMaximum;
  derivedMaximum: DerivedMaximum;
}

interface CorpusCase {
  id: string;
  category: 'determinate' | 'unknown' | 'rejection';
  description: string;
  input: unknown;
  expected:
    | { kind: 'observations'; observations: ExpectedObservation[] }
    | { kind: 'error'; messageContains: string };
}

interface Corpus {
  version: number;
  description: string;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/prefetch-limit-corpus-v1/corpus.json', import.meta.url),
);

const requiredIds = [
  'replica-growth-crosses-limit',
  'exact-equality-at-limit',
  'reduced-prefetch-stays-within-limit',
  'same-queue-name-separate-scopes',
  'unknown-replica-multiplicity',
  'unsupported-channel-semantics',
  'mixed-revisions-after-and-limits-rejected',
  'mixed-units-rejected',
];

function projectObservation(obs: QueueConsumerPrefetchObservation): ExpectedObservation {
  return {
    code: obs.code,
    queue: obs.queue,
    consumer: obs.consumer,
    replica: obs.replica,
    revision: obs.revision,
    file: obs.file,
    ...(obs.line === undefined ? {} : { line: obs.line }),
    headSha: obs.headSha,
    evidenceLevel: obs.evidenceLevel,
    ...(obs.beforeDerivedMaximum === undefined
      ? {}
      : { beforeDerivedMaximum: obs.beforeDerivedMaximum }),
    derivedMaximum: obs.derivedMaximum,
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(expected: readonly ExpectedObservation[], actual: readonly ExpectedObservation[]) {
  const remaining = expected.map(canonical);
  let truePositives = 0;
  for (const obs of actual) {
    const key = canonical(obs);
    const index = remaining.indexOf(key);
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenom = truePositives + falsePositives;
  const recallDenom = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenom ? truePositives / precisionDenom : null,
    recall: recallDenom ? truePositives / recallDenom : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('prefetch limit evaluation corpus v1', () => {
  it('replays fixtures offline, matches exact labels and attribution, and scores determinate cases', () => {
    const corpus = loadCorpus();
    const expectedDeterminate: ExpectedObservation[] = [];
    const actualDeterminate: ExpectedObservation[] = [];
    let unknownCases = 0;
    let rejectionCases = 0;

    for (const item of corpus.cases) {
      if (item.category === 'rejection') {
        expect(item.expected.kind, item.id).toBe('error');
        if (item.expected.kind !== 'error') continue;
        expect(() => reviewQueueConsumerPrefetch(item.input), item.id).toThrow(
          item.expected.messageContains,
        );
        rejectionCases++;
        continue;
      }

      expect(item.expected.kind, item.id).toBe('observations');
      if (item.expected.kind !== 'observations') continue;

      const result = reviewQueueConsumerPrefetch(item.input);
      const projected = result.observations.map(projectObservation);
      expect(projected, item.id).toEqual(item.expected.observations);

      if (item.category === 'unknown') {
        unknownCases++;
      } else {
        expectedDeterminate.push(...item.expected.observations);
        actualDeterminate.push(...projected);
      }
    }

    const metrics = score(expectedDeterminate, actualDeterminate);
    console.info('Prefetch limit corpus determinate scores', {
      ...metrics,
      unknownCases,
      rejectionCases,
    });

    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toBe(2);
    expect(rejectionCases).toBe(2);
  });

  it('fails scoring on a missed positive, a spurious result, or wrong scope attribution', () => {
    const corpus = loadCorpus();
    const expected: ExpectedObservation[] = [];
    const actual: ExpectedObservation[] = [];

    for (const item of corpus.cases) {
      if (item.category !== 'determinate' || item.expected.kind !== 'observations') continue;
      expected.push(...item.expected.observations);
      actual.push(...reviewQueueConsumerPrefetch(item.input).observations.map(projectObservation));
    }

    // Missed positive drops recall below 1.
    const missedPositive = actual.slice(1);
    expect(score(expected, missedPositive)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.5,
    });

    // Spurious observation on beta/jobs drops precision below 1.
    const spurious: ExpectedObservation = {
      ...actual[0]!,
      queue: { scope: 'beta', name: 'jobs' },
      file: 'deploy/beta-jobs.yaml',
    };
    expect(score(expected, [...actual, spurious])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });

    // Wrong scope attribution registers both a false positive and a miss.
    const wrongScope = actual.map((obs) =>
      obs.queue.scope === 'alpha' ? { ...obs, queue: { scope: 'beta', name: 'jobs' } } : obs,
    );
    expect(score(expected, wrongScope)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
