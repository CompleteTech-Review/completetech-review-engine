import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessLicenseExceptionCoverage,
  type LicenseExceptionCoverageInput,
  type LicenseExceptionCoverageResult,
  type LicenseExceptionTextStatus,
} from '../src/license-exception-coverage.js';

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly inventoryCompleteness: LicenseExceptionCoverageInput['inventoryCompleteness'];
  readonly reviewedExceptionTexts: LicenseExceptionCoverageInput['reviewedExceptionTexts'];
  readonly scan: LicenseExceptionCoverageInput['scan'];
  readonly expected: LicenseExceptionCoverageResult;
}

interface CorpusFile {
  readonly version: number;
  readonly corpusId: string;
  readonly cases: readonly CorpusCase[];
}

interface TupleLabel {
  readonly caseId: string;
  readonly packageName: string;
  readonly packageVersion: string;
  readonly identifier: string;
  readonly textStatus: LicenseExceptionTextStatus;
}

interface ScoreSummary {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/exception-text-corpus-v1/corpus.json', import.meta.url),
);

function tupleKey(label: TupleLabel): string {
  return JSON.stringify([
    label.caseId,
    label.packageName,
    label.packageVersion,
    label.identifier,
    label.textStatus,
  ]);
}

function collectTuples(
  caseId: string,
  result: LicenseExceptionCoverageResult,
): { determinate: string[]; unknown: string[] } {
  const determinate: string[] = [];
  const unknown: string[] = [];
  const seenPerPackageException = new Set<string>();

  for (const pkg of result.packages) {
    for (const ref of pkg.exceptions) {
      const identity = JSON.stringify([caseId, pkg.name, pkg.version, ref.identifier]);
      if (seenPerPackageException.has(identity)) {
        throw new Error(`duplicate package-version-exception tuple: ${identity}`);
      }
      seenPerPackageException.add(identity);

      const key = tupleKey({
        caseId,
        packageName: pkg.name,
        packageVersion: pkg.version,
        identifier: ref.identifier,
        textStatus: ref.textStatus,
      });
      if (ref.textStatus === 'unknown') {
        unknown.push(key);
      } else {
        determinate.push(key);
      }
    }
  }

  return { determinate, unknown };
}

function scoreDeterminate(expected: readonly string[], actual: readonly string[]): ScoreSummary {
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

function loadCorpus(): CorpusFile {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;
}

describe('license exception text coverage corpus v1', () => {
  it('replays synthetic fixtures with exact results, attribution, no text copying, and separate unknown reporting', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('exception-text-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'compound-and-or-repeated-and-versions',
      'incomplete-inventory-distinct-from-missing',
      'unknown-exception-with-complete-inventory',
      'mixed-scan-statuses-no-exceptions',
      'clean-all-covered-static-tool',
    ]);

    const expectedDeterminate: string[] = [];
    const actualDeterminate: string[] = [];
    const expectedUnknown: string[] = [];
    const actualUnknown: string[] = [];

    for (const item of corpus.cases) {
      const result = assessLicenseExceptionCoverage({
        scan: item.scan,
        reviewedExceptionTexts: item.reviewedExceptionTexts,
        inventoryCompleteness: item.inventoryCompleteness,
      });

      expect(result, item.id).toEqual(item.expected);
      expect(result.provenance, `${item.id}: provenance`).toEqual(item.expected.provenance);
      expect(result.evidenceLevel, `${item.id}: evidenceLevel`).toBe(item.expected.evidenceLevel);

      const serialized = JSON.stringify(result);
      for (const supplied of item.reviewedExceptionTexts) {
        expect(
          serialized,
          `${item.id}: must not copy text for ${supplied.identifier}`,
        ).not.toContain(supplied.text);
        const marker = supplied.text.split(':')[0];
        if (marker) {
          expect(
            serialized,
            `${item.id}: must not copy text marker for ${supplied.identifier}`,
          ).not.toContain(marker);
        }
      }

      const expectedTuples = collectTuples(item.id, item.expected);
      const actualTuples = collectTuples(item.id, result);
      expectedDeterminate.push(...expectedTuples.determinate);
      actualDeterminate.push(...actualTuples.determinate);
      expectedUnknown.push(...expectedTuples.unknown);
      actualUnknown.push(...actualTuples.unknown);
    }

    const metrics = scoreDeterminate(expectedDeterminate, actualDeterminate);
    const unknownMetrics = scoreDeterminate(expectedUnknown, actualUnknown);

    console.info('Exception text coverage corpus scores', {
      determinate: metrics,
      unknowns: {
        expectedCount: expectedUnknown.length,
        actualCount: actualUnknown.length,
        matchedCount: unknownMetrics.truePositives,
      },
    });

    expect(metrics).toEqual({
      truePositives: 9,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(expectedUnknown).toHaveLength(1);
    expect(actualUnknown).toEqual(expectedUnknown);
  });

  it('keeps scoring sensitive to missed positives and spurious results', () => {
    const corpus = loadCorpus();
    const expectedDeterminate = corpus.cases.flatMap(
      (item) => collectTuples(item.id, item.expected).determinate,
    );
    const baselineActual = corpus.cases.flatMap(
      (item) =>
        collectTuples(
          item.id,
          assessLicenseExceptionCoverage({
            scan: item.scan,
            reviewedExceptionTexts: item.reviewedExceptionTexts,
            inventoryCompleteness: item.inventoryCompleteness,
          }),
        ).determinate,
    );

    const missedPositive = baselineActual.slice(1);
    const missedScore = scoreDeterminate(expectedDeterminate, missedPositive);
    expect(missedScore.misses).toBe(1);
    expect(missedScore.recall).toBeCloseTo(8 / 9);
    expect(() => expect(missedScore.recall).toBe(1)).toThrow();

    const spuriousEntry = tupleKey({
      caseId: 'mixed-scan-statuses-no-exceptions',
      packageName: 'conflict-pkg',
      packageVersion: '1.0.0',
      identifier: 'Unrelated-only-exception',
      textStatus: 'present',
    });
    const withSpurious = [...baselineActual, spuriousEntry];
    const spuriousScore = scoreDeterminate(expectedDeterminate, withSpurious);
    expect(spuriousScore.falsePositives).toBe(1);
    expect(spuriousScore.precision).toBeCloseTo(9 / 10);
    expect(() => expect(spuriousScore.precision).toBe(1)).toThrow();
  });
});
