import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOutputEnumDelta } from '../src/output-enum-delta.js';

type Direction = 'narrowed' | 'widened' | 'replacement';
interface Label {
  property: string;
  direction: Direction;
  removedValuesCount: number | null;
  newlyAdmittedValuesCount: number | null;
  beforeConstraint: 'enum' | 'absent';
  afterConstraint: 'enum' | 'absent';
}
interface Case {
  id: string;
  before: unknown;
  after: unknown;
  expected: Label[];
  expectedStatus?: 'complete' | 'inconclusive';
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/scalar-output-enum-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'equal-size-replacement',
  'pure-widening',
  'narrowing',
  'reordered-values-clean',
  'constraint-removal',
  'simultaneous-two-properties',
  'malformed-mixed-enum-with-legitimate-change',
];

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => JSON.stringify(label) === JSON.stringify(observation),
    );
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function enumMembers(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(enumMembers);
  if (value === null || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  return [
    ...(Array.isArray(record.enum)
      ? record.enum.filter((item): item is string => typeof item === 'string')
      : []),
    ...Object.values(record).flatMap(enumMembers),
  ];
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard scalar output enum corpus v1', () => {
  it('replays exact cases, scores property directions and counts, and keeps members private', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const unavailable: string[] = [];
    const clean: string[] = [];
    const diagnosticsText: string[] = [];
    const memberTexts: string[] = [];

    for (const item of corpus.cases) {
      memberTexts.push(...enumMembers(item.before), ...enumMembers(item.after));
      const result = compareOutputEnumDelta(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus ?? 'complete');
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      diagnosticsText.push(JSON.stringify(result.diagnostics));
      for (const member of enumMembers(item.before).concat(enumMembers(item.after)))
        expect(JSON.stringify(result.diagnostics), item.id).not.toContain(member);

      if (result.status === 'inconclusive') {
        expect(result.diagnostics).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        expect(item.expected, `${item.id}: inconclusive case has no score labels`).toEqual([]);
        unavailable.push(item.id);
        continue;
      }

      const observations: Label[] = result.diagnostics.map((diagnostic) => {
        if (diagnostic.code !== 'enum-values-changed')
          throw new Error('complete result has an unscored diagnostic');
        expect(diagnostic.evidenceLevel).toBe('model_inferred');
        const direction: Direction =
          diagnostic.beforeConstraint === 'absent'
            ? 'narrowed'
            : diagnostic.afterConstraint === 'absent'
              ? 'widened'
              : diagnostic.removedValuesCount === 0
                ? 'widened'
                : diagnostic.newlyAdmittedValuesCount === 0
                  ? 'narrowed'
                  : 'replacement';
        return {
          property: diagnostic.property,
          direction,
          removedValuesCount: diagnostic.removedValuesCount,
          newlyAdmittedValuesCount: diagnostic.newlyAdmittedValuesCount,
          beforeConstraint: diagnostic.beforeConstraint,
          afterConstraint: diagnostic.afterConstraint,
        };
      });
      const caseScore = score(item.expected, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected observations`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing observations`).toBe(0);
      if (item.expected.length === 0) clean.push(item.id);
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    const report = { measured, clean, unavailable };
    const reportText = JSON.stringify(report);
    for (const member of memberTexts) expect(reportText).not.toContain(member);
    for (const member of memberTexts)
      for (const diagnostics of diagnosticsText) expect(diagnostics).not.toContain(member);
    console.info('scalar output enum corpus local report', report);
    expect(measured).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(clean).toEqual(['reordered-values-clean']);
    expect(unavailable).toEqual(['malformed-mixed-enum-with-legitimate-change']);
  });

  it('shows a wrong property label fails one to one scoring', () => {
    const label: Label = {
      property: 'mode',
      direction: 'replacement',
      removedValuesCount: 1,
      newlyAdmittedValuesCount: 1,
      beforeConstraint: 'enum',
      afterConstraint: 'enum',
    };
    expect(score([label], [{ ...label, property: 'wrong-property' }])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
