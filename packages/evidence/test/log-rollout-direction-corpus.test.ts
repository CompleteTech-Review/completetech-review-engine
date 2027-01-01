import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLogConsumerContracts,
  type LogConsumerContractsDiagnostic,
} from '../src/log-consumer-contracts.js';
import {
  compareLogProducerCompatibility,
  type LogProducerCompatibilityDiagnostic,
} from '../src/log-producer-compatibility.js';

type Case = {
  id: string;
  input: Parameters<typeof compareLogProducerCompatibility>[0] & {
    consumers: Parameters<typeof compareLogConsumerContracts>[0]['consumers'];
  };
  expected: {
    producer: LogProducerCompatibilityDiagnostic[];
    consumers: LogConsumerContractsDiagnostic[];
  };
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/log-rollout-direction-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedIds = ['forward-rollout', 'reversed-rollout', 'incomplete-inventory'];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('log rollout direction corpus v1', () => {
  it('replays hand-labeled producer and consumer diagnostics in both revision directions', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      schemaVersion: number;
      cases: Case[];
    };
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const producerExpected: LogProducerCompatibilityDiagnostic[] = [];
    const producerActual: LogProducerCompatibilityDiagnostic[] = [];
    const newlyExpected: LogConsumerContractsDiagnostic[] = [];
    const newlyActual: LogConsumerContractsDiagnostic[] = [];
    const existingExpected: LogConsumerContractsDiagnostic[] = [];
    const existingActual: LogConsumerContractsDiagnostic[] = [];

    for (const item of corpus.cases) {
      const producer = compareLogProducerCompatibility({
        before: item.input.before,
        after: item.input.after,
      });
      const consumers = compareLogConsumerContracts(item.input);
      const producerScore = score(item.expected.producer, producer.diagnostics);
      const consumerScore = score(item.expected.consumers, consumers.diagnostics);
      expect(producerScore.extras, `${item.id}: extra producer diagnostics`).toBe(0);
      expect(producerScore.misses, `${item.id}: missing producer diagnostics`).toBe(0);
      expect(consumerScore.extras, `${item.id}: extra consumer diagnostics`).toBe(0);
      expect(consumerScore.misses, `${item.id}: missing consumer diagnostics`).toBe(0);

      if (item.id === 'incomplete-inventory') {
        expect(producer.status).toBe('inconclusive');
        expect(consumers.status).toBe('inconclusive');
        continue;
      }
      expect(producer.status).toBe('complete');
      expect(consumers.status).toBe('complete');
      producerExpected.push(...item.expected.producer);
      producerActual.push(...producer.diagnostics);
      newlyExpected.push(
        ...item.expected.consumers.filter(
          (diagnostic) =>
            diagnostic.code !== 'inconclusive' && diagnostic.state === 'newly-incompatible',
        ),
      );
      newlyActual.push(
        ...consumers.diagnostics.filter(
          (diagnostic) =>
            diagnostic.code !== 'inconclusive' && diagnostic.state === 'newly-incompatible',
        ),
      );
      existingExpected.push(
        ...item.expected.consumers.filter(
          (diagnostic) =>
            diagnostic.code !== 'inconclusive' && diagnostic.state === 'existing-mismatch',
        ),
      );
      existingActual.push(
        ...consumers.diagnostics.filter(
          (diagnostic) =>
            diagnostic.code !== 'inconclusive' && diagnostic.state === 'existing-mismatch',
        ),
      );
    }

    const producerScore = score(producerExpected, producerActual);
    const newConsumerScore = score(newlyExpected, newlyActual);
    const existingConsumerScore = score(existingExpected, existingActual);
    console.info('producer regression scores', producerScore);
    console.info('new consumer incompatibility scores', newConsumerScore);
    console.info('preexisting consumer mismatch scores', existingConsumerScore);
    expect(producerScore).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(newConsumerScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(existingConsumerScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const changed = { ...producerExpected[0]!, field: 'changed-label' };
    expect(score([changed], [producerExpected[0]!])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
