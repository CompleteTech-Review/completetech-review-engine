import { describe, expect, it } from 'vitest';
import {
  diffProtobufMapTypes,
  type ProtobufMapField,
  type ProtobufMapInventory,
} from '../src/protobuf-map-types.js';
import {
  diffProtobufOneofMembership,
  type ProtobufOneofField,
  type ProtobufOneofInventory,
  type ProtobufOneofMessage,
} from '../src/protobuf-oneof-membership.js';

type DefectLabel = {
  caseId: string;
  fullName: string;
  fieldNumber: number;
  kind: 'changed-oneof-membership' | 'changed-map-key-type' | 'changed-map-value-type';
};
type UnknownCoverage = { caseId: string; side: 'before' | 'after'; kind: string };
type Case = {
  id: string;
  description: string;
  before: ProtobufOneofInventory;
  after: ProtobufOneofInventory;
  mapsBefore: ProtobufMapInventory;
  mapsAfter: ProtobufMapInventory;
  labels: DefectLabel[];
  unknown: UnknownCoverage[];
};

const field = (number: number, oneof?: string): ProtobufOneofField => ({
  number,
  name: `field_${number}`,
  type: 'string',
  ...(oneof ? { oneof } : {}),
});
const message = (fullName: string, fields: ProtobufOneofField[]): ProtobufOneofMessage => ({
  fullName,
  fields,
});
const map = (overrides: Partial<ProtobufMapField> = {}): ProtobufMapField => ({
  fullName: 'acme.v1.Catalog',
  fieldNumber: 7,
  entryName: 'acme.v1.Catalog.ItemsEntry',
  keyType: 'string',
  valueType: { kind: 'scalar', identity: 'int32' },
  ...overrides,
});
const oneofs = (
  messages: ProtobufOneofMessage[],
  status: ProtobufOneofInventory['status'] = 'complete',
): ProtobufOneofInventory => ({ status, messages });
const maps = (
  records: ProtobufMapField[],
  status: ProtobufMapInventory['status'] = 'complete',
): ProtobufMapInventory => ({ status, maps: records });

const corpus: Case[] = [
  {
    id: 'retained-field-enters-oneof',
    description: 'A retained field joins an explicit oneof.',
    before: oneofs([message('acme.v1.Preference', [field(1), field(2)])]),
    after: oneofs([message('acme.v1.Preference', [field(1, 'choice'), field(2, 'choice')])]),
    mapsBefore: maps([]),
    mapsAfter: maps([]),
    labels: [1, 2].map((fieldNumber) => ({
      caseId: 'retained-field-enters-oneof',
      fullName: 'acme.v1.Preference',
      fieldNumber,
      kind: 'changed-oneof-membership',
    })),
    unknown: [],
  },
  {
    id: 'retained-field-leaves-oneof',
    description: 'A retained field leaves an explicit oneof.',
    before: oneofs([message('acme.v1.Preference', [field(1, 'choice'), field(2, 'choice')])]),
    after: oneofs([message('acme.v1.Preference', [field(1), field(2, 'choice')])]),
    mapsBefore: maps([]),
    mapsAfter: maps([]),
    labels: [1, 2].map((fieldNumber) => ({
      caseId: 'retained-field-leaves-oneof',
      fullName: 'acme.v1.Preference',
      fieldNumber,
      kind: 'changed-oneof-membership',
    })),
    unknown: [],
  },
  {
    id: 'map-key-and-value-drift',
    description: 'One map changes key and value types; each component is an independent defect.',
    before: oneofs([]),
    after: oneofs([]),
    mapsBefore: maps([map()]),
    mapsAfter: maps([map({ keyType: 'uint64', valueType: { kind: 'scalar', identity: 'bytes' } })]),
    labels: [
      {
        caseId: 'map-key-and-value-drift',
        fullName: 'acme.v1.Catalog',
        fieldNumber: 7,
        kind: 'changed-map-key-type',
      },
      {
        caseId: 'map-key-and-value-drift',
        fullName: 'acme.v1.Catalog',
        fieldNumber: 7,
        kind: 'changed-map-value-type',
      },
    ],
    unknown: [],
  },
  {
    id: 'same-number-distinct-messages',
    description:
      'Identical numbers in distinct message names are independent; one message changes.',
    before: oneofs([message('alpha.v1.Value', [field(3)]), message('beta.v1.Value', [field(3)])]),
    after: oneofs([
      message('alpha.v1.Value', [field(3, 'choice'), field(4, 'choice')]),
      message('beta.v1.Value', [field(3)]),
    ]),
    mapsBefore: maps([]),
    mapsAfter: maps([]),
    labels: [3].map((fieldNumber) => ({
      caseId: 'same-number-distinct-messages',
      fullName: 'alpha.v1.Value',
      fieldNumber,
      kind: 'changed-oneof-membership',
    })),
    unknown: [],
  },
  {
    id: 'incomplete-then-corrected-revision',
    description:
      'An incomplete snapshot leaves membership coverage unknown; a corrected complete pair exposes the defect.',
    before: oneofs([message('acme.v1.Settings', [field(1), field(2)])], 'incomplete'),
    after: oneofs([message('acme.v1.Settings', [field(1, 'choice'), field(2, 'choice')])]),
    mapsBefore: maps([]),
    mapsAfter: maps([]),
    labels: [1, 2].map((fieldNumber) => ({
      caseId: 'incomplete-then-corrected-revision',
      fullName: 'acme.v1.Settings',
      fieldNumber,
      kind: 'changed-oneof-membership',
    })),
    unknown: [
      {
        caseId: 'incomplete-then-corrected-revision',
        side: 'before',
        kind: 'inventory-incomplete',
      },
    ],
  },
  {
    id: 'corrected-complete-revision',
    description: 'The corrected complete inventory pair gives a measurable membership comparison.',
    before: oneofs([message('acme.v1.Settings', [field(1), field(2)])]),
    after: oneofs([message('acme.v1.Settings', [field(1, 'choice'), field(2, 'choice')])]),
    mapsBefore: maps([]),
    mapsAfter: maps([]),
    labels: [1, 2].map((fieldNumber) => ({
      caseId: 'corrected-complete-revision',
      fullName: 'acme.v1.Settings',
      fieldNumber,
      kind: 'changed-oneof-membership',
    })),
    unknown: [],
  },
  {
    id: 'clean-control',
    description: 'Unchanged oneof and map definitions are negative controls.',
    before: oneofs([message('acme.v1.Clean', [field(1, 'choice'), field(2, 'choice')])]),
    after: oneofs([message('acme.v1.Clean', [field(1, 'renamed'), field(2, 'renamed')])]),
    mapsBefore: maps([map()]),
    mapsAfter: maps([map()]),
    labels: [],
    unknown: [],
  },
];

function key(label: DefectLabel): string {
  return JSON.stringify([label.caseId, label.fullName, label.fieldNumber, label.kind]);
}
function scoreOneToOne(expected: readonly DefectLabel[], actual: readonly DefectLabel[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const prediction of actual) {
    const index = remaining.indexOf(key(prediction));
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
function evaluate(entry: Case): { predictions: DefectLabel[]; unknown: UnknownCoverage[] } {
  const oneofResult = diffProtobufOneofMembership({ before: entry.before, after: entry.after });
  const mapResult = diffProtobufMapTypes({ before: entry.mapsBefore, after: entry.mapsAfter });
  const predictions: DefectLabel[] = [
    ...oneofResult.diagnostics.flatMap((diagnostic) =>
      diagnostic.code === 'changed-oneof-membership'
        ? [
            {
              caseId: entry.id,
              fullName: diagnostic.fullName,
              fieldNumber: diagnostic.fieldNumber,
              kind: diagnostic.code,
            },
          ]
        : [],
    ),
    ...mapResult.diagnostics.flatMap((diagnostic) =>
      diagnostic.code === 'changed-map-key-type' || diagnostic.code === 'changed-map-value-type'
        ? [
            {
              caseId: entry.id,
              fullName: diagnostic.fullName,
              fieldNumber: diagnostic.fieldNumber,
              kind: diagnostic.code,
            },
          ]
        : [],
    ),
  ];
  const unknown: UnknownCoverage[] = [
    ...oneofResult.diagnostics.flatMap((diagnostic) =>
      diagnostic.code === 'inventory-incomplete' || diagnostic.code === 'inventory-unknown'
        ? [{ caseId: entry.id, side: diagnostic.side, kind: diagnostic.code }]
        : [],
    ),
    ...mapResult.diagnostics.flatMap((diagnostic) =>
      diagnostic.code === 'map-inventory-incomplete' || diagnostic.code === 'map-inventory-unknown'
        ? [{ caseId: entry.id, side: diagnostic.side, kind: diagnostic.code }]
        : [],
    ),
  ];
  return { predictions, unknown };
}

describe('ReleaseGuard protobuf membership companion corpus v1', () => {
  it('scores independently labeled defects by message, number and change kind', () => {
    expect(new Set(corpus.map(({ id }) => id)).size).toBe(corpus.length);
    const expected = corpus.flatMap(({ labels }) => labels);
    const actual: DefectLabel[] = [];
    const unknown: UnknownCoverage[] = [];
    for (const entry of corpus) {
      for (const label of entry.labels) expect(label.caseId).toBe(entry.id);
      const result = evaluate(entry);
      actual.push(...result.predictions);
      unknown.push(...result.unknown);
    }
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 11,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 11,
      recallDenominator: 11,
      precision: 1,
      recall: 1,
    });
    expect(unknown).toEqual(corpus.flatMap(({ unknown: labels }) => labels));
    expect(scoreOneToOne([], [])).toMatchObject({ precision: null, recall: null });
  });

  it('detects a dropped label and counts a duplicate prediction as a false positive', () => {
    const entry = corpus.find(({ id }) => id === 'map-key-and-value-drift')!;
    const actual = evaluate(entry).predictions;
    expect(scoreOneToOne(entry.labels, actual.slice(1))).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 0.5,
    });
    expect(scoreOneToOne(entry.labels, [...actual, actual[0]!])).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
