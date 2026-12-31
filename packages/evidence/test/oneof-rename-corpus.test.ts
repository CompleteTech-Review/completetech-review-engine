import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufOneofNames,
  type ProtobufOneofNameObservation,
} from '../src/protobuf-oneof-name-changes.js';
import type { ProtobufOneofInventory } from '../src/protobuf-oneof-membership.js';

type Case = {
  id: string;
  category: 'supported' | 'unsupported' | 'incomplete';
  reason?: string;
  input: { before: ProtobufOneofInventory; after: ProtobufOneofInventory };
  expected: ProtobufOneofNameObservation[];
  expectedStatus?: 'inconclusive';
  expectedDiagnostic?: Record<string, unknown>;
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/oneof-rename-corpus-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'ordinary-rename',
  'two-names-swapped-memberships-stay-identifiable',
  'split-is-not-one-rename',
  'merge-is-not-one-rename',
  'member-type-change-suppresses-rename',
  'synthetic-proto3-optional-wrapper-excluded',
  'incomplete-membership-kept-separate',
];
const key = (item: ProtobufOneofNameObservation) => JSON.stringify(item);

function score(
  expected: readonly ProtobufOneofNameObservation[],
  actual: readonly ProtobufOneofNameObservation[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('protobuf oneof rename corpus v1', () => {
  it('replays the fictional labels and records complete and incomplete results separately', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);

    const supported = corpus.cases.filter((item) => item.category === 'supported');
    const unsupported = corpus.cases.filter((item) => item.category === 'unsupported');
    const incomplete = corpus.cases.filter((item) => item.category === 'incomplete');
    const expected: ProtobufOneofNameObservation[] = [];
    const actual: ProtobufOneofNameObservation[] = [];
    for (const item of corpus.cases) {
      const result = diffProtobufOneofNames(item.input);
      expect(result.observations, `${item.id}: observations`).toEqual(item.expected);
      if (item.expectedStatus) expect(result.status, item.id).toBe(item.expectedStatus);
      else expect(result.status, item.id).toBe('compared');
      if (item.expectedDiagnostic)
        expect(result.diagnostics).toContainEqual(item.expectedDiagnostic);
      if (item.category === 'supported') {
        expected.push(...item.expected);
        actual.push(...result.observations);
      }
    }
    expect(supported).toHaveLength(2);
    expect(unsupported.map(({ id }) => id)).toEqual([
      'split-is-not-one-rename',
      'merge-is-not-one-rename',
      'member-type-change-suppresses-rename',
      'synthetic-proto3-optional-wrapper-excluded',
    ]);
    expect(unsupported.every((item) => item.reason)).toBe(true);
    expect(incomplete).toHaveLength(1);
    expect(score(expected, actual)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('preserves observations when message fields and inventory order are replayed in reverse', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find((candidate) => candidate.id === expectedIds[1])!;
    const original = diffProtobufOneofNames(item.input);
    const shuffled = diffProtobufOneofNames({
      before: {
        ...item.input.before,
        messages: [...item.input.before.messages]
          .reverse()
          .map((m) => ({ ...m, fields: [...m.fields].reverse() })),
      },
      after: {
        ...item.input.after,
        messages: [...item.input.after.messages]
          .reverse()
          .map((m) => ({ ...m, fields: [...m.fields].reverse() })),
      },
    });
    expect(shuffled.status).toBe(original.status);
    expect(score(item.expected, shuffled.observations)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('penalizes an expected rename whose plausible name pair has the wrong member set', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find((candidate) => candidate.id === expectedIds[1])!;
    const actual = diffProtobufOneofNames(item.input).observations;
    const exchangedExpectedSets = item.expected.map((observation) => ({
      ...observation,
      fieldNumbers: observation.fieldNumbers[0] === 1 ? [3, 4] : [1, 2],
    }));
    expect(score(exchangedExpectedSets, actual)).toEqual({
      truePositives: 0,
      extras: 2,
      misses: 2,
      precision: 0,
      recall: 0,
    });
  });
});
