import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldNames,
  type ProtobufFieldNameChange,
} from '../src/protobuf-field-name-delta.js';
import {
  diffProtobufMessageRemovals,
  type ProtobufMessageRemoval,
} from '../src/protobuf-message-removals.js';
import type { ProtobufInventory } from '../src/protobuf-field-delta.js';
import type { ProtobufNameInventory } from '../src/protobuf-field-name-delta.js';

type Label =
  | { kind: 'removed-message'; fullName: string }
  | {
      kind: 'source-field-rename';
      fullName: string;
      fieldNumber: number;
      beforeName: string;
      afterName: string;
    };
type Revision = {
  id: string;
  fieldInventory: ProtobufInventory;
  nameInventory: ProtobufNameInventory;
};
type Replay = {
  id: string;
  beforeRevisionId: string;
  afterRevisionId: string;
  labels: Label[];
  uncertain?: string;
};
type Corpus = { schemaVersion: number; corpusId: string; revisions: Revision[]; replays: Replay[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/protobuf-source-identity-v1/corpus.json', import.meta.url),
);
const cleanIds = [
  'seeded-message-removal-and-field-renames',
  'independent-clean-declaration-reorder',
];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('protobuf-source-identity-v1');
  expect(corpus.replays.map(({ id }) => id).sort()).toEqual(
    [...cleanIds, 'incomplete-inventories', 'duplicate-field-number'].sort(),
  );
  return corpus;
}

function key(label: Label): string {
  return label.kind === 'removed-message'
    ? JSON.stringify([label.kind, label.fullName])
    : JSON.stringify([
        label.kind,
        label.fullName,
        label.fieldNumber,
        label.beforeName,
        label.afterName,
      ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function replay(corpus: Corpus, item: Replay) {
  const revisions = new Map(corpus.revisions.map((revision) => [revision.id, revision]));
  const before = revisions.get(item.beforeRevisionId)!;
  const after = revisions.get(item.afterRevisionId)!;
  const removals =
    item.id === 'duplicate-field-number'
      ? undefined
      : diffProtobufMessageRemovals({
          before: before.fieldInventory,
          after: after.fieldInventory,
        });
  const names = diffProtobufFieldNames({
    before: before.nameInventory,
    after: after.nameInventory,
  });
  const actual: Label[] = [
    ...(removals?.diagnostics
      .filter(
        (diagnostic): diagnostic is ProtobufMessageRemoval => diagnostic.code === 'removed-message',
      )
      .map(({ fullName }) => ({ kind: 'removed-message' as const, fullName })) ?? []),
    ...names.changes
      .filter(
        (change): change is Extract<ProtobufFieldNameChange, { code: 'source-field-rename' }> =>
          change.code === 'source-field-rename',
      )
      .map(({ fullName, fieldNumber, beforeName, afterName }) => ({
        kind: 'source-field-rename' as const,
        fullName,
        fieldNumber,
        beforeName,
        afterName,
      })),
  ];
  return { removals, names, actual };
}

describe('protobuf source identity corpus v1', () => {
  it('scores full message removals separately from retained parent and field-number renames', () => {
    const corpus = loadCorpus();
    const seeded = corpus.replays.find(({ id }) => id === cleanIds[0])!;
    const result = replay(corpus, seeded);
    expect(result.removals.status).toBe('compared');
    expect(result.names.status).toBe('compared');
    expect(score(seeded.labels, result.actual)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(
      score(
        seeded.labels.filter((item) => item.kind === 'removed-message'),
        result.actual.filter((item) => item.kind === 'removed-message'),
      ),
    ).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(
      score(
        seeded.labels.filter((item) => item.kind === 'source-field-rename'),
        result.actual.filter((item) => item.kind === 'source-field-rename'),
      ),
    ).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.actual.filter((item) => item.kind === 'source-field-rename').map(key)).toEqual(
      seeded.labels.filter((item) => item.kind === 'source-field-rename').map(key),
    );
    expect(result.actual).not.toContainEqual(
      expect.objectContaining({ kind: 'source-field-rename', fullName: 'acme.v1.Gone' }),
    );
    expect(result.names.changes.map((change) => change.code)).toEqual([
      'source-field-rename',
      'source-field-rename',
    ]);
  });

  it('has zero false positives for clean declaration reorderings', () => {
    const corpus = loadCorpus();
    const clean = corpus.replays.find(({ id }) => id === 'independent-clean-declaration-reorder')!;
    const result = replay(corpus, clean);
    expect(result.actual).toEqual([]);
    expect(score(clean.labels, result.actual)).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
  });

  it('keeps incomplete inventories and duplicate field numbers outside definitive scoring', () => {
    const corpus = loadCorpus();
    const incomplete = corpus.replays.find(({ id }) => id === 'incomplete-inventories')!;
    const uncertain = replay(corpus, incomplete);
    expect(uncertain.removals.status).toBe('inconclusive');
    expect(uncertain.names.status).toBe('inconclusive');
    expect(uncertain.actual).toEqual([]);
    expect(incomplete.uncertain).toBeTruthy();

    const duplicate = corpus.replays.find(({ id }) => id === 'duplicate-field-number')!;
    const ambiguous = replay(corpus, duplicate);
    expect(ambiguous.removals).toBeUndefined();
    expect(ambiguous.names.status).toBe('inconclusive');
    expect(ambiguous.names.changes).toEqual([]);
    expect(ambiguous.names.diagnostics).toContainEqual({
      code: 'ambiguous-message',
      fullName: 'acme.v1.Record',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
    expect(duplicate.uncertain).toBeTruthy();
  });
});
