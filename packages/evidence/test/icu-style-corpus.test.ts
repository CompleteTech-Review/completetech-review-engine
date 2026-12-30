import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareIcuFormatStyleParity,
  type IcuFormatStyleDiagnostic,
  type IcuFormatStyleParityInput,
} from '../src/icu-format-style-parity.js';

interface CorpusCase {
  id: string;
  syntheticMessageBodies: string[];
  input: IcuFormatStyleParityInput;
  expected: IcuFormatStyleDiagnostic[];
  inconclusive: IcuFormatStyleDiagnostic[];
}

interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/icu-style-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'branch-currency-skeleton-changed',
  'repeated-arguments-swapped-order',
  'corrected-head-restores-formatting',
  'explicit-default-vs-unavailable-metadata',
  'unsupported-syntax-not-clean',
  'branch-time-style-changed',
];

const INCONCLUSIVE_CODES = new Set([
  'format-metadata-unavailable',
  'syntax-unavailable',
  'unsupported-syntax',
  'unknown-message',
]);

function sameLocation(
  left: IcuFormatStyleDiagnostic['sourceLocation'],
  right: IcuFormatStyleDiagnostic['sourceLocation'],
): boolean {
  return left?.file === right?.file && left?.line === right?.line && left?.column === right?.column;
}

function samePath(
  left: IcuFormatStyleDiagnostic['path'],
  right: IcuFormatStyleDiagnostic['path'],
): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((segment, index) => segment === right[index]);
}

function sameDiagnostic(left: IcuFormatStyleDiagnostic, right: IcuFormatStyleDiagnostic): boolean {
  return (
    left.code === right.code &&
    left.messageId === right.messageId &&
    sameLocation(left.sourceLocation, right.sourceLocation) &&
    sameLocation(left.targetLocation, right.targetLocation) &&
    left.argument === right.argument &&
    left.argumentKind === right.argumentKind &&
    samePath(left.path, right.path) &&
    left.sourceStyle === right.sourceStyle &&
    left.targetStyle === right.targetStyle &&
    left.sourceSkeleton === right.sourceSkeleton &&
    left.targetSkeleton === right.targetSkeleton &&
    left.sourceDefault === right.sourceDefault &&
    left.targetDefault === right.targetDefault &&
    left.reason === right.reason
  );
}

function score(
  expected: readonly IcuFormatStyleDiagnostic[],
  actual: readonly IcuFormatStyleDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(label, observation));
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.length).toBeGreaterThan(0);
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

describe('LocaleGuard ICU format style corpus v1', () => {
  it('scores style differences and inconclusive diagnostics one to one without message bodies', () => {
    const corpus = loadCorpus();
    const expectedStyle: IcuFormatStyleDiagnostic[] = [];
    const actualStyle: IcuFormatStyleDiagnostic[] = [];
    const expectedInconclusive: IcuFormatStyleDiagnostic[] = [];
    const actualInconclusive: IcuFormatStyleDiagnostic[] = [];

    for (const item of corpus.cases) {
      const result = compareIcuFormatStyleParity(item.input);
      expect(result.evidenceLevel).toBe('static_tool');

      const serialized = JSON.stringify(result);
      for (const body of item.syntheticMessageBodies) {
        expect(serialized, `${item.id}: result must omit full message bodies`).not.toContain(body);
      }

      const styleDiagnostics = result.diagnostics.filter((d) => !INCONCLUSIVE_CODES.has(d.code));
      const inconclusiveDiagnostics = result.diagnostics.filter((d) =>
        INCONCLUSIVE_CODES.has(d.code),
      );

      if (item.id === 'unsupported-syntax-not-clean') {
        expect(inconclusiveDiagnostics.length).toBeGreaterThan(0);
      }

      const styleScore = score(item.expected, styleDiagnostics);
      expect(styleScore.falsePositives, `${item.id}: extra style diagnostics`).toBe(0);
      expect(styleScore.misses, `${item.id}: missed style diagnostics`).toBe(0);

      const inconclusiveScore = score(item.inconclusive, inconclusiveDiagnostics);
      expect(inconclusiveScore.falsePositives, `${item.id}: extra inconclusive diagnostics`).toBe(
        0,
      );
      expect(inconclusiveScore.misses, `${item.id}: missed inconclusive diagnostics`).toBe(0);

      expectedStyle.push(...item.expected);
      actualStyle.push(...styleDiagnostics);
      expectedInconclusive.push(...item.inconclusive);
      actualInconclusive.push(...inconclusiveDiagnostics);
    }

    const measuredStyle = score(expectedStyle, actualStyle);
    const measuredInconclusive = score(expectedInconclusive, actualInconclusive);
    console.info('icu format style differences', measuredStyle);
    console.info('icu format inconclusive diagnostics', measuredInconclusive);

    expect(measuredStyle).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(measuredInconclusive).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('produces a miss and an extra when a branch label is changed', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'branch-currency-skeleton-changed',
    )!;
    const actual = compareIcuFormatStyleParity(item.input).diagnostics;
    const changedLabel = [{ ...item.expected[0]!, path: ['payment', 'card'] }];
    expect(score(changedLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('does not let a duplicate actual diagnostic consume the same expected label twice', () => {
    const item = loadCorpus().cases.find(
      (candidate) => candidate.id === 'branch-currency-skeleton-changed',
    )!;
    const duplicatedActual = [...item.expected, ...item.expected];
    expect(score(item.expected, duplicatedActual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
