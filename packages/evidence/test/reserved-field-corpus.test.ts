import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufNumberReservations,
  type ProtobufNumberReservationDiagnostic,
  type ProtobufNumberReservationsResult,
  type ProtobufNumberSourceRef,
} from '../src/protobuf-number-reservations.js';

type ReuseLabel = {
  readonly fullName: string;
  readonly fieldNumber: number;
};

type ExpectedReuse = ReuseLabel & {
  readonly reservationSource?: ProtobufNumberSourceRef;
  readonly fieldSource?: ProtobufNumberSourceRef;
};

type ExpectedNotice =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufNumberSourceRef;
    };

type CorpusCase = {
  readonly id: string;
  readonly description: string;
  readonly input: Parameters<typeof diffProtobufNumberReservations>[0];
};

type LabelCase = {
  readonly id: string;
  readonly expectedStatus: ProtobufNumberReservationsResult['status'];
  readonly expectedReuses: readonly ExpectedReuse[];
  readonly expectedNotices: readonly ExpectedNotice[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/reserved-field-corpus-v1/corpus.json', import.meta.url),
);
const labelsPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/reserved-field-corpus-v1/labels.json', import.meta.url),
);

const expectedCaseIds = [
  'neighboring-range-and-scoped-message',
  'range-endpoints-and-wide-interval',
  'corrected-revision-reassigned-tag',
  'added-field-outside-reserved-ranges',
  'clean-sibling-message-reuse',
  'partial-inventory-incomplete-before',
  'partial-message-incomplete-after',
  'unknown-inventory-after',
] as const;

const labelKey = (label: ReuseLabel): string => JSON.stringify([label.fullName, label.fieldNumber]);

function validateCaseIds(
  corpusCases: readonly { readonly id: string }[],
  labelCases: readonly { readonly id: string }[],
): Map<string, number> {
  const seenCorpus = new Set<string>();
  for (const item of corpusCases) {
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new Error('invalid empty case id in corpus');
    }
    if (seenCorpus.has(item.id)) {
      throw new Error(`repeated case id in corpus: ${item.id}`);
    }
    seenCorpus.add(item.id);
  }

  const labelIndex = new Map<string, number>();
  for (let i = 0; i < labelCases.length; i++) {
    const item = labelCases[i]!;
    if (typeof item.id !== 'string' || item.id.trim().length === 0) {
      throw new Error('invalid empty case id in labels');
    }
    if (labelIndex.has(item.id)) {
      throw new Error(`repeated case id in labels: ${item.id}`);
    }
    labelIndex.set(item.id, i);
  }

  for (const id of seenCorpus) {
    if (!labelIndex.has(id)) {
      throw new Error(`missing expected label for case id: ${id}`);
    }
  }
  for (const id of labelIndex.keys()) {
    if (!seenCorpus.has(id)) {
      throw new Error(`missing corpus case for label id: ${id}`);
    }
  }

  return labelIndex;
}

function scoreExactReuses(expected: readonly ReuseLabel[], actual: readonly ReuseLabel[]) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = labelKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  let truePositives = 0;
  for (const item of actual) {
    const key = labelKey(item);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(key, count - 1);
    }
  }

  const falsePositives = actual.length - truePositives;
  const falseNegatives = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

const reuseDiagnostics = (
  diagnostics: readonly ProtobufNumberReservationDiagnostic[],
): Extract<ProtobufNumberReservationDiagnostic, { code: 'reused-reserved-field-number' }>[] =>
  diagnostics.filter(
    (
      item,
    ): item is Extract<
      ProtobufNumberReservationDiagnostic,
      { code: 'reused-reserved-field-number' }
    > => item.code === 'reused-reserved-field-number',
  );

const coverageNotices = (diagnostics: readonly ProtobufNumberReservationDiagnostic[]) =>
  diagnostics.filter((item) => item.code !== 'reused-reserved-field-number');

describe('ReleaseGuard reserved protobuf field corpus v1', () => {
  it('replays every versioned fixture, keeps labels separate, and scores exact reuse matches', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    const labels = JSON.parse(readFileSync(labelsPath, 'utf8')) as {
      version: number;
      cases: LabelCase[];
    };

    expect(corpus.version).toBe(1);
    expect(labels.version).toBe(1);

    const labelIndex = validateCaseIds(corpus.cases, labels.cases);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    const expectedScoreable: ReuseLabel[] = [];
    const actualScoreable: ReuseLabel[] = [];
    let unscoredCases = 0;

    for (const item of corpus.cases) {
      const label = labels.cases[labelIndex.get(item.id)!]!;
      const result = diffProtobufNumberReservations(item.input);

      expect(result.status, `${item.id}: status`).toBe(label.expectedStatus);
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.evidenceLevel, `${item.id}: evidence ceiling`).toBe('static_tool');
      }

      const reuses = reuseDiagnostics(result.diagnostics);
      const notices = coverageNotices(result.diagnostics);

      expect(
        notices.map(({ evidenceLevel: _level, ...rest }) => rest),
        `${item.id}: coverage notices`,
      ).toEqual(label.expectedNotices);

      expect(
        reuses.map((diag) => ({
          fullName: diag.fullName,
          fieldNumber: diag.fieldNumber,
          ...(diag.reservationSource ? { reservationSource: diag.reservationSource } : {}),
          ...(diag.fieldSource ? { fieldSource: diag.fieldSource } : {}),
        })),
        `${item.id}: reuse diagnostics and source coordinates`,
      ).toEqual(label.expectedReuses);

      const hasUncertainInput =
        item.input.before.status !== 'complete' ||
        item.input.after.status !== 'complete' ||
        item.input.before.messages.some((message) => message.incomplete) ||
        item.input.after.messages.some((message) => message.incomplete);

      if (hasUncertainInput) {
        expect(result.status, `${item.id}: uncertain coverage must never be compared`).toBe(
          'inconclusive',
        );
        expect(notices.length, `${item.id}: uncertain coverage notice`).toBeGreaterThan(0);
      }

      if (result.status === 'inconclusive') {
        unscoredCases++;
        continue;
      }

      expectedScoreable.push(
        ...label.expectedReuses.map(({ fullName, fieldNumber }) => ({ fullName, fieldNumber })),
      );
      actualScoreable.push(
        ...reuses.map(({ fullName, fieldNumber }) => ({ fullName, fieldNumber })),
      );
    }

    const metrics = scoreExactReuses(expectedScoreable, actualScoreable);
    console.info('Reserved protobuf field corpus exact-pair scores', {
      ...metrics,
      unscoredCases,
    });

    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscoredCases).toBe(3);
  });

  it('rejects missing, orphan, empty, and repeated case IDs', () => {
    expect(() => validateCaseIds([{ id: 'a' }, { id: 'b' }], [{ id: 'a' }])).toThrow(
      'missing expected label for case id: b',
    );
    expect(() => validateCaseIds([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }])).toThrow(
      'missing corpus case for label id: b',
    );
    expect(() => validateCaseIds([{ id: 'a' }, { id: 'a' }], [{ id: 'a' }])).toThrow(
      'repeated case id in corpus: a',
    );
    expect(() => validateCaseIds([{ id: 'a' }], [{ id: 'a' }, { id: 'a' }])).toThrow(
      'repeated case id in labels: a',
    );
    expect(() => validateCaseIds([{ id: ' ' }], [{ id: ' ' }])).toThrow(
      'invalid empty case id in corpus',
    );
    expect(() => validateCaseIds([{ id: 'a' }], [{ id: '' }])).toThrow(
      'invalid empty case id in labels',
    );
  });

  it('detects wrong message names, wrong tag numbers, and duplicate observations', () => {
    const expected: ReuseLabel[] = [
      { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 11 },
      { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 13 },
    ];

    expect(
      scoreExactReuses(expected, [
        { fullName: 'fictional.catalog.v1.Item', fieldNumber: 11 },
        { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 13 },
      ]),
    ).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });

    expect(
      scoreExactReuses(expected, [
        { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 10 },
        { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 13 },
      ]),
    ).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });

    expect(
      scoreExactReuses(expected, [
        { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 11 },
        { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 11 },
        { fullName: 'fictional.billing.v1.Invoice', fieldNumber: 13 },
      ]),
    ).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
