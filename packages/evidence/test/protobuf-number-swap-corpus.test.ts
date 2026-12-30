import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldRenumbering,
  type ProtobufFieldRenumbering,
  type ProtobufRenumberingInventory,
} from '../src/protobuf-field-renumbering.js';

type Label = Pick<
  ProtobufFieldRenumbering,
  'fullName' | 'kind' | 'fieldName' | 'beforeNumber' | 'afterNumber'
>;
type CorpusCase = {
  id: string;
  before: ProtobufRenumberingInventory;
  after: ProtobufRenumberingInventory;
  expected: Label[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/protobuf-number-swap-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const labelKey = (label: Label) =>
  JSON.stringify([
    label.fullName,
    label.kind,
    label.fieldName,
    label.beforeNumber,
    label.afterNumber,
  ]);
const findingLabel = (finding: ProtobufFieldRenumbering): Label => ({
  fullName: finding.fullName,
  kind: finding.kind,
  fieldName: finding.fieldName,
  beforeNumber: finding.beforeNumber,
  afterNumber: finding.afterNumber,
});

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('protobuf field renumbering corpus v1', () => {
  it('replays the real helper against exact, independently authored labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      ['incomplete-inventory-and-message', 'qualified-moves-and-swap'].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const result = diffProtobufFieldRenumbering({ before: item.before, after: item.after });
      expect(result.renumberings.map(findingLabel), item.id).toEqual(item.expected);
      if (item.id === 'qualified-moves-and-swap') {
        expect(result.renumberings[0]).toMatchObject({
          beforeSource: { file: 'proto/record.proto', line: 4 },
          afterSource: { file: 'proto/record.proto', line: 12 },
        });
      }
      expected.push(...item.expected.map(labelKey));
      actual.push(...result.renumberings.map((finding) => labelKey(findingLabel(finding))));
      if (item.id === 'incomplete-inventory-and-message') {
        expect(result.status).toBe('inconclusive');
        expect(result.diagnostics).toEqual([
          { code: 'inventory-incomplete', side: 'before', evidenceLevel: 'static_tool' },
          {
            code: 'incomplete-message',
            fullName: 'acme.v1.Partial',
            side: 'before',
            source: { file: 'proto/partial.proto', line: 1 },
            evidenceLevel: 'static_tool',
          },
        ]);
      } else {
        expect(result.status).toBe('compared');
      }
    }

    const metrics = score(expected, actual);
    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const deliberatelyWrongExpectation = [...expected];
    deliberatelyWrongExpectation[0] = labelKey({
      fullName: 'acme.v1.Record',
      kind: 'swap',
      fieldName: 'id',
      beforeNumber: 1,
      afterNumber: 9,
    });
    expect(score(deliberatelyWrongExpectation, actual)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 1,
      precision: 0.8,
      recall: 0.8,
    });
  });
});
