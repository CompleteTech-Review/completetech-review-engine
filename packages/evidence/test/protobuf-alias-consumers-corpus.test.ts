import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufEnumAliasOrder,
  type ProtobufEnumAliasOrderDiagnostic,
  type ProtobufEnumAliasOrderInventory,
} from '../src/protobuf-enum-alias-order.js';
import {
  diffProtobufJsonEnumConsumerFit,
  type ProtobufJsonEnumConsumerFitDiagnostic,
  type ProtobufJsonEnumConsumerInventory,
  type ProtobufJsonEnumFieldInventory,
} from '../src/protobuf-json-enum-consumer-fit.js';

type Diagnostic = ProtobufEnumAliasOrderDiagnostic | ProtobufJsonEnumConsumerFitDiagnostic;

type Case = {
  id: string;
  after: ProtobufEnumAliasOrderInventory;
  labels: {
    preferred: Extract<ProtobufEnumAliasOrderDiagnostic, { number: number }>[];
    consumer: Extract<ProtobufJsonEnumConsumerFitDiagnostic, { fieldName: string }>[];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/protobuf-alias-consumers-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: number;
  before: ProtobufEnumAliasOrderInventory;
  retainedFields: ProtobufJsonEnumFieldInventory;
  consumers: ProtobufJsonEnumConsumerInventory;
  cases: Case[];
};

function replay({ id, after }: Case) {
  const { before, retainedFields, consumers } = corpus;
  const preferred = diffProtobufEnumAliasOrder({ before, after });
  const consumer = diffProtobufJsonEnumConsumerFit({
    beforeFields: retainedFields,
    afterFields: retainedFields,
    beforeEnums: before,
    afterEnums: after,
    consumers,
  });
  expect(preferred.status, id).toBe('compared');
  expect(consumer.status, id).toBe('compared');
  return { preferred: preferred.diagnostics, consumer: consumer.diagnostics };
}

// Consume one whole label per match. Neither diagnostic order nor object key order matters.
function score(labels: readonly Diagnostic[], observations: readonly Diagnostic[]) {
  const missing = [...labels];
  const extras: Diagnostic[] = [];
  for (const observation of observations) {
    const index = missing.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index === -1) extras.push(observation);
    else missing.splice(index, 1);
  }
  return { truePositives: labels.length - missing.length, extras, missing };
}

describe('protobuf alias and JSON consumer corpus v1', () => {
  it('covers the exact seeded cases and clean controls', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'mixed-packages',
      'reassign-recorded-spelling',
      'remove-recorded-secondary',
      'remove-unrecorded-secondary',
      'swap-leading-aliases',
      'swap-secondary-aliases',
    ]);
  });

  it.each(['preferred', 'consumer'] as const)('scores %s labels within each case', (kind) => {
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const item of corpus.cases) {
      const actual = replay(item);
      const result = score(item.labels[kind], actual[kind]);
      expect.soft(result, item.id).toMatchObject({ extras: [], missing: [] });
      truePositives += result.truePositives;
      falsePositives += result.extras.length;
      falseNegatives += result.missing.length;
    }
    const metrics = {
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
    };
    console.info(kind, metrics);
    expect(metrics).toEqual({
      truePositives: kind === 'preferred' ? 2 : 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('charges one miss and one extra for each substituted identity', () => {
    const item = corpus.cases.find(({ id }) => id === 'mixed-packages')!;
    const { preferred, consumer } = replay(item);
    const drift = item.labels.preferred[0]!;
    const wrongPackage = { ...drift, fullName: 'shipping.State' };
    expect(score([wrongPackage], preferred)).toEqual({
      truePositives: 0,
      missing: [wrongPackage],
      extras: [drift],
    });

    const removed = item.labels.consumer.find(
      (label) => label.code === 'removed-consumer-enum-alias',
    )!;
    const moved = item.labels.consumer.find(
      (label) => label.code === 'reassigned-consumer-enum-spelling',
    )!;
    const wrongField = { ...removed, fieldNumber: 2 };
    expect(score([moved, wrongField], consumer)).toEqual({
      truePositives: 1,
      missing: [wrongField],
      extras: [removed],
    });
    const wrongNumber = { ...moved, afterNumber: 3 };
    expect(score([removed, wrongNumber], consumer)).toEqual({
      truePositives: 1,
      missing: [wrongNumber],
      extras: [moved],
    });
    expect(score([removed, removed], consumer)).toEqual({
      truePositives: 1,
      missing: [removed],
      extras: [moved],
    });
  });
});
