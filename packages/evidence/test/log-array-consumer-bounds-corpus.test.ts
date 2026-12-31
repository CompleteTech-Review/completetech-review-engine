import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareLogConsumerArrayCardinality,
  type LogConsumerArrayCardinalityDiagnostic,
  type LogConsumerArrayCardinalityInput,
  type LogProducerArrayField,
} from '../src/log-consumer-array-cardinality.js';

type Violation = Extract<LogConsumerArrayCardinalityDiagnostic, { state: string }>;
type Observation = Violation & { caseId: string };
interface Consumer {
  id: string;
  schemaVersion: string;
  minItems: number;
  maxItems: number;
}
interface Revision {
  id: string;
  kind: 'seeded' | 'clean';
  before: LogProducerArrayField[];
  after: LogProducerArrayField[];
  updatedConsumer?: Consumer;
  expected: (Violation & { witness: number[] })[];
}

const corpusPath = new URL(
  '../../../fixtures/evaluation/log-array-consumer-bounds-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  event: string;
  consumers: Consumer[];
  cases: Revision[];
};

function readers({ updatedConsumer }: Revision) {
  return corpus.consumers.map((reader) =>
    updatedConsumer?.id === reader.id ? updatedConsumer : reader,
  );
}

// Enumerate every possible length in this finite corpus. Absence has no length.
const arrays = Array.from({ length: 7 }, (_, length) => Array.from({ length }, (_, i) => i + 1));
function examples({ bounds, presence }: LogProducerArrayField) {
  if (!bounds || bounds.maxItems === 'unbounded' || bounds.maxItems >= arrays.length) {
    throw new Error('Producer range outside the enumerated domain');
  }
  const present = arrays.slice(bounds.minItems, bounds.maxItems + 1);
  return presence === 'optional' ? [undefined, ...present] : present;
}

function witnesses(revision: Revision) {
  const labels = [];
  for (const { id, schemaVersion, minItems, maxItems } of readers(revision)) {
    for (const field of revision.after) {
      const previous = revision.before.find(({ path }) => isDeepStrictEqual(path, field.path))!;
      const before = examples(previous);
      const after = examples(field);
      for (const code of ['too-short', 'too-long'] as const) {
        const rejected = (value: number[] | undefined) =>
          value !== undefined &&
          (code === 'too-short' ? value.length < minItems : value.length > maxItems);
        if (before.some(rejected)) continue;
        const witness = after.find(rejected);
        if (witness !== undefined) {
          labels.push({
            consumerId: id,
            schemaVersion,
            event: corpus.event,
            path: field.path,
            code,
            state: 'newly-incompatible',
            witness,
          });
        }
      }
    }
  }
  return labels;
}

function replay(revision: Revision, consumers = readers(revision)): Observation[] {
  const inventory = (version: string, fields: LogProducerArrayField[]) => ({
    complete: true,
    contract: { version, events: [{ name: corpus.event, complete: true, fields }] },
  });
  const input: LogConsumerArrayCardinalityInput = {
    before: inventory('v1', revision.before),
    after: inventory('v2', revision.after),
    consumers: consumers.map(({ id, schemaVersion, minItems, maxItems }) => ({
      id,
      schemaVersion,
      requirements: revision.before.map(({ path }) => ({
        event: corpus.event,
        path,
        minItems,
        maxItems,
      })),
    })),
  };
  const result = compareLogConsumerArrayCardinality(input);
  expect(result.status, revision.id).toBe('complete');
  expect(result.evidenceCeiling).toBe('static_tool');
  const observations: Observation[] = [];
  for (const diagnostic of result.diagnostics) {
    if (!('state' in diagnostic)) throw new Error(`${revision.id}: ${diagnostic.code}`);
    if (diagnostic.state === 'newly-incompatible') {
      observations.push({ caseId: revision.id, ...diagnostic });
    }
  }
  if (revision.id === 'already-outside-both-bounds') {
    expect(
      result.diagnostics.filter((d) => 'state' in d && d.state === 'existing-mismatch'),
    ).toHaveLength(3);
  }
  return observations;
}

function score(actual: Observation[], expected: Observation[]) {
  const unmatched = [...expected];
  for (const observation of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(observation, label));
    if (index !== -1) unmatched.splice(index, 1);
  }
  const misses = unmatched.length;
  const truePositives = expected.length - misses;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const expected = corpus.cases.flatMap(({ id, expected }) =>
  expected.map(({ witness: _witness, ...label }) => ({ caseId: id, ...label })),
);

describe('log array consumer bounds corpus v1', () => {
  it('covers the seeded revisions and clean controls with independent array witnesses', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'already-outside-both-bounds',
      'both-consumers-overflow',
      'existing-pager-overflow',
      'inclusive-endpoints',
      'optional-empty',
      'presence-only',
      'producer-and-pager-edit',
      'split-siblings',
    ]);
    for (const revision of corpus.cases) {
      expect(revision.kind, revision.id).toBe(revision.expected.length ? 'seeded' : 'clean');
      expect(witnesses(revision), revision.id).toEqual(revision.expected);
    }
  });

  it('varies absence independently of an empty array', () => {
    const presence = corpus.cases.find(({ id }) => id === 'presence-only')!;
    const empty = corpus.cases.find(({ id }) => id === 'optional-empty')!;
    expect(presence.after).toEqual(empty.before);
    expect(examples(presence.before[0]!)).toEqual(arrays.slice(1, 4));
    expect(examples(presence.after[0]!)).toEqual([undefined, ...arrays.slice(1, 4)]);
    expect(examples(empty.after[0]!)).toEqual([undefined, ...arrays.slice(0, 4)]);
  });

  it('changes the failing bound when the pager contract changes alongside the producer', () => {
    const joint = corpus.cases.find(({ id }) => id === 'producer-and-pager-edit')!;
    expect(replay(joint, corpus.consumers)).toEqual([
      {
        caseId: joint.id,
        consumerId: 'pager',
        schemaVersion: 'pager-v1',
        event: 'batch',
        path: ['response', 'items'],
        code: 'too-long',
        state: 'newly-incompatible',
      },
    ]);
    expect(replay(joint)).toMatchObject([{ schemaVersion: 'pager-v2', code: 'too-short' }]);
  });

  it('scores each new diagnostic once and detects scrambled attribution', () => {
    const actual = corpus.cases.flatMap((revision) => replay(revision));
    const measured = score(actual, expected);
    console.info('Log array consumer bounds', measured);
    expect(measured).toEqual({ truePositives: 8, extras: 0, misses: 0, precision: 1, recall: 1 });

    const swappedPaths = actual.map((item) =>
      item.caseId === 'split-siblings'
        ? { ...item, path: [item.path[0] === 'request' ? 'response' : 'request', 'items'] }
        : item,
    );
    const swappedConsumers = actual.map((item) =>
      item.caseId === 'split-siblings'
        ? { ...item, consumerId: item.consumerId === 'indexer' ? 'pager' : 'indexer' }
        : item,
    );
    for (const scrambled of [swappedPaths, swappedConsumers]) {
      expect(score(scrambled, expected)).toEqual({
        truePositives: 6,
        extras: 2,
        misses: 2,
        precision: 0.75,
        recall: 0.75,
      });
    }
  });

  it('counts a duplicate in place of another observation as an extra and a miss', () => {
    const [first, second] = expected.filter(({ caseId }) => caseId === 'split-siblings');
    expect(score([first!, first!], [first!, second!])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
