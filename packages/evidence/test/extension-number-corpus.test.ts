import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_EXTENSION_COLLISIONS_VERSION,
  diffProtobufExtensionCollisions,
  type ProtobufExtensionCollision,
  type ProtobufExtensionInventory,
} from '../src/protobuf-extension-collisions.js';

type Label = Pick<ProtobufExtensionCollision, 'extendee' | 'number' | 'extensions'>;
interface CorpusCase {
  id: string;
  description: string;
  before: ProtobufExtensionInventory;
  after: ProtobufExtensionInventory;
  labels: Label[];
  unavailable?: 'incomplete-import-inventory' | 'missing-inventory';
}
interface Corpus {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/extension-number-corpus-v1/corpus.json', import.meta.url),
);

function identity(label: Label): string {
  return JSON.stringify([
    label.extendee,
    label.number,
    ...label.extensions.map(({ fullName, source }) => [fullName, source?.file, source?.line]),
  ]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(identity(label));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('extension-number-corpus-v1');
  expect(corpus.checkerVersion).toBe(PROTOBUF_EXTENSION_COLLISIONS_VERSION);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'third-extension-adds-two-pairs',
    'distinct-extendees-and-resolved-collision',
    'incomplete-import-inventory',
    'unknown-missing-inventory',
  ]);
  return corpus;
}

function newlyColliding(result: ReturnType<typeof diffProtobufExtensionCollisions>): Label[] {
  return result.diagnostics.flatMap((diagnostic) =>
    diagnostic.code === 'extension-field-number-collision' && diagnostic.classification === 'new'
      ? [
          {
            extendee: diagnostic.extendee,
            number: diagnostic.number,
            extensions: diagnostic.extensions,
          },
        ]
      : [],
  );
}

describe('protobuf extension number corpus v1', () => {
  it('replays normalized synthetic inventories and preserves deterministic pair attribution', () => {
    const corpus = loadCorpus();
    const scoreable: CorpusCase[] = [];
    const actual: Label[] = [];
    const expected: Label[] = [];
    for (const example of corpus.cases) {
      const result = diffProtobufExtensionCollisions({
        before: example.before,
        after: example.after,
      });
      expect(result.validatorVersion).toBe(corpus.checkerVersion);
      if (example.unavailable) {
        expect(result.status).toBe('inconclusive');
        const side = example.unavailable === 'missing-inventory' ? 'after' : 'before';
        expect(result.diagnostics).toContainEqual({
          code:
            example.unavailable === 'missing-inventory'
              ? 'inventory-unknown'
              : 'inventory-incomplete',
          side,
          evidenceLevel: 'static_tool',
        });
        expect(result.diagnostics).toContainEqual({
          code: 'incomplete-import-inventory',
          side,
          evidenceLevel: 'static_tool',
        });
        expect(newlyColliding(result)).toEqual([]);
        continue;
      }
      expect(result.status).toBe('compared');
      expect(scoreOneToOne(example.labels, newlyColliding(result))).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      const reversed = diffProtobufExtensionCollisions({
        before: { ...example.before, extensions: [...example.before.extensions].reverse() },
        after: { ...example.after, extensions: [...example.after.extensions].reverse() },
      });
      expect(newlyColliding(reversed)).toEqual(newlyColliding(result));
      scoreable.push(example);
      actual.push(...newlyColliding(result));
      expected.push(...example.labels);
    }
    expect(scoreable.map(({ id }) => id)).toEqual([
      'third-extension-adds-two-pairs',
      'distinct-extendees-and-resolved-collision',
    ]);
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(
      corpus.cases.filter(({ unavailable }) => unavailable).map(({ unavailable }) => unavailable),
    ).toEqual(['incomplete-import-inventory', 'missing-inventory']);
  });

  it('rejects a wrong pair even when the reported and labeled totals agree', () => {
    const example = loadCorpus().cases[0]!;
    const result = diffProtobufExtensionCollisions({
      before: example.before,
      after: example.after,
    });
    const actual = newlyColliding(result);
    const wrongLabels = example.labels.map((label, index) =>
      index === 0
        ? {
            ...label,
            extensions: [
              label.extensions[0]!,
              { fullName: 'acme.ext.wrong' },
            ] as Label['extensions'],
          }
        : label,
    );
    expect(wrongLabels).toHaveLength(actual.length);
    expect(scoreOneToOne(wrongLabels, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('uses source attribution in pair identity', () => {
    const example = loadCorpus().cases[0]!;
    const result = diffProtobufExtensionCollisions({
      before: example.before,
      after: example.after,
    });
    const altered = newlyColliding(result).map((label, index) =>
      index === 0
        ? {
            ...label,
            extensions: label.extensions.map((extension, extensionIndex) =>
              extensionIndex === 0
                ? { ...extension, source: { file: 'elsewhere.proto', line: 7 } }
                : extension,
            ) as Label['extensions'],
          }
        : label,
    );
    expect(scoreOneToOne(example.labels, altered)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });
});
