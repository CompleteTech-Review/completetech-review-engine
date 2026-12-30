import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufEnumReservations,
  type ProtobufEnumInventory,
  type ProtobufEnumReservationDiagnostic,
} from '../src/protobuf-enum-reservations.js';

type Label = Extract<ProtobufEnumReservationDiagnostic, { valueName: string }>;
type Revision = { id: string; inventory: ProtobufEnumInventory };
type Replay = {
  id: string;
  beforeRevisionId: string;
  afterRevisionId: string;
  labels: Label[];
  uncertain?: string;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  revisions: Revision[];
  replays: Replay[];
  decoys: Array<{ kind: string; fullName: string; shortName: string; note: string }>;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/protobuf-enum-reservation-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredRevisionIds = [
  'enum-reservations-seeded-v1',
  'enum-reservations-seeded-head-v1',
  'enum-reservations-corrected-head-v1',
  'enum-reservations-independent-clean-base-v1',
  'enum-reservations-independent-clean-head-v1',
  'enum-reservations-incomplete-head-v1',
] as const;
const requiredReplayIds = [
  'seeded-reservation-reuse',
  'corrected-seeded-revision',
  'independent-clean-revisions',
  'incomplete-enumeration',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('protobuf-enum-reservation-corpus-v1');
  expect(corpus.revisions.map(({ id }) => id).sort()).toEqual([...requiredRevisionIds].sort());
  expect(corpus.replays.map(({ id }) => id).sort()).toEqual([...requiredReplayIds].sort());
  expect(corpus.decoys).toContainEqual({
    kind: 'message',
    fullName: 'acme.v1.Shared',
    shortName: 'Shared',
    note: 'A message declaration shares its short name with the enum descriptor; it is not an enum inventory item.',
  });
  return corpus;
}

function label(diagnostic: Label): Label {
  return {
    code: diagnostic.code,
    fullName: diagnostic.fullName,
    valueName: diagnostic.valueName,
    valueNumber: diagnostic.valueNumber,
    ...(diagnostic.beforeSource ? { beforeSource: diagnostic.beforeSource } : {}),
    ...(diagnostic.afterSource ? { afterSource: diagnostic.afterSource } : {}),
    evidenceLevel: diagnostic.evidenceLevel,
  };
}

function key(item: Label): string {
  return JSON.stringify([
    item.code,
    item.fullName,
    item.valueName,
    item.valueNumber,
    item.beforeSource ?? null,
    item.afterSource ?? null,
    item.evidenceLevel,
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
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
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function replay(corpus: Corpus, item: Replay, permute = false) {
  const revisions = new Map(corpus.revisions.map((revision) => [revision.id, revision]));
  const before = revisions.get(item.beforeRevisionId)!.inventory;
  const after = revisions.get(item.afterRevisionId)!.inventory;
  const ordered = (inventory: ProtobufEnumInventory): ProtobufEnumInventory =>
    permute
      ? {
          ...inventory,
          enums: [...inventory.enums].reverse().map((descriptor) => ({
            ...descriptor,
            values: [...descriptor.values].reverse(),
            ...(descriptor.reservedNumbers
              ? { reservedNumbers: [...descriptor.reservedNumbers].reverse() }
              : {}),
            ...(descriptor.reservedNames
              ? { reservedNames: [...descriptor.reservedNames].reverse() }
              : {}),
          })),
        }
      : inventory;
  return diffProtobufEnumReservations({ before: ordered(before), after: ordered(after) });
}

const findings = (diagnostics: readonly ProtobufEnumReservationDiagnostic[]) =>
  diagnostics.filter((diagnostic): diagnostic is Label => 'valueName' in diagnostic).map(label);

describe('protobuf enum reservation corpus v1', () => {
  it('replays fixed seeded, corrected, and independent clean revisions against exact labels', () => {
    const corpus = loadCorpus();
    const scored: Label[] = [];
    for (const item of corpus.replays.filter(({ uncertain }) => !uncertain)) {
      const result = replay(corpus, item);
      expect(result.status, item.id).toBe('compared');
      const actual = findings(result.diagnostics);
      expect(
        score(item.labels, actual),
        `${item.id}: enum, value, reservation kind, and source`,
      ).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      expect(replay(corpus, item, true)).toEqual(result);
      scored.push(...actual);
    }
    expect(
      score(
        corpus.replays.filter(({ uncertain }) => !uncertain).flatMap(({ labels }) => labels),
        scored,
      ),
    ).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 6,
      recallDenominator: 6,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps incomplete enumeration explicitly uncertain and excludes visible candidates from scoring', () => {
    const corpus = loadCorpus();
    const item = corpus.replays.find(({ id }) => id === 'incomplete-enumeration')!;
    const result = replay(corpus, item);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual({
      code: 'inventory-incomplete',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
    expect(findings(result.diagnostics)).toEqual([]);
    expect(item.labels).toEqual([]);
  });

  it('rejects a perturbed independent label one to one', () => {
    const corpus = loadCorpus();
    const item = corpus.replays.find(({ id }) => id === 'seeded-reservation-reuse')!;
    const actual = findings(replay(corpus, item).diagnostics);
    const wrong = item.labels.map((entry, index) =>
      index === 0 ? { ...entry, fullName: 'other.v1.State' } : entry,
    );
    expect(score(wrong, actual)).toMatchObject({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});
