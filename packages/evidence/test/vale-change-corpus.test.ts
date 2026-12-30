import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectValeProseEvidence,
  type ValeExecutionMetadata,
  type ValeFileStatus,
  type ValeObservation,
  type ValeProjectedFinding,
  type ValeRunStatus,
} from '../src/vale-prose-evidence.js';

interface ExpectedFile {
  readonly path: string;
  readonly status: ValeFileStatus;
  readonly evidenceLevel: 'static_tool' | null;
}

interface ExpectedFinding {
  readonly check: string;
  readonly severity: ValeObservation['severity'];
  readonly path: string;
  readonly line: number;
  readonly change: ValeProjectedFinding['change'];
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly execution: ValeExecutionMetadata;
  readonly input: {
    readonly files: readonly { readonly path: string; readonly status: ValeFileStatus }[];
    readonly changedFiles: Parameters<typeof projectValeProseEvidence>[1]['changedFiles'];
    readonly observations: readonly ValeObservation[];
  };
  readonly expected: {
    readonly status: ValeRunStatus;
    readonly evidenceLevel: 'static_tool' | null;
    readonly files: readonly ExpectedFile[];
    readonly findings: readonly ExpectedFinding[];
  };
}

interface Corpus {
  readonly version: number;
  readonly corpusId: string;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/vale-change-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'same-observation-unchanged-revision',
  'same-observation-changed-revision',
  'identical-lines-one-file-corrected',
  'adjacent-ranges-mixed-severity',
  'complete-clean-no-observations',
  'partial-no-observations-skipped-file',
  'partial-no-observations-failed-file',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('vale-change-corpus-v1');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function findingKey(item: ExpectedFinding): string {
  return JSON.stringify([item.path, item.line, item.check, item.severity, item.change]);
}

function scoreOneToOne(
  expected: readonly ExpectedFinding[],
  actual: readonly ExpectedFinding[],
): Score {
  const remaining = expected.map(findingKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(findingKey(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function projectFinding(item: ExpectedFinding | ValeProjectedFinding): ExpectedFinding {
  return {
    check: item.check,
    severity: item.severity,
    path: item.path,
    line: item.line,
    change: item.change,
  };
}

describe('DocSmith Vale change corpus v1', () => {
  it('replays hand-labeled observations and independently checks file and run coverage', () => {
    const corpus = loadCorpus();
    const expectedAll: ExpectedFinding[] = [];
    const actualAll: ExpectedFinding[] = [];

    for (const item of corpus.cases) {
      const result = projectValeProseEvidence(item.execution, item.input);
      expect(result.status, `${item.id}: run coverage`).toBe(item.expected.status);
      expect(result.evidenceLevel, `${item.id}: run evidence level`).toBe(
        item.expected.evidenceLevel,
      );
      expect(result.files, `${item.id}: file status labels`).toEqual(item.expected.files);

      const expected = item.expected.findings.map(projectFinding);
      const actual = result.findings.map(projectFinding);
      const caseScore = scoreOneToOne(expected, actual);
      expect(caseScore.falsePositives, `${item.id}: unexpected findings`).toBe(0);
      expect(caseScore.misses, `${item.id}: missed findings`).toBe(0);
      expectedAll.push(...expected);
      actualAll.push(...actual);
    }

    const score = scoreOneToOne(expectedAll, actualAll);
    console.info('vale-change-corpus-v1 observations', score);
    expect(score).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
  });

  it('detects a changed hand-label and distinguishes partial empty coverage from clean', () => {
    const corpus = loadCorpus();
    const changedCase = corpus.cases.find(({ id }) => id === 'same-observation-changed-revision');
    expect(changedCase).toBeDefined();
    const result = projectValeProseEvidence(changedCase!.execution, changedCase!.input);
    const changedLabels = changedCase!.expected.findings.map((item, index) =>
      index === 0 ? { ...item, change: 'unchanged_file' as const } : item,
    );
    const driftScore = scoreOneToOne(changedLabels, result.findings.map(projectFinding));
    expect(driftScore).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
    expect(() => expect(driftScore.falsePositives + driftScore.misses).toBe(0)).toThrow();

    const clean = corpus.cases.find(({ id }) => id === 'complete-clean-no-observations')!;
    const partial = corpus.cases.find(({ id }) => id === 'partial-no-observations-skipped-file')!;
    const cleanResult = projectValeProseEvidence(clean.execution, clean.input);
    const partialResult = projectValeProseEvidence(partial.execution, partial.input);
    expect(cleanResult.findings).toHaveLength(0);
    expect(partialResult.findings).toHaveLength(0);
    expect(cleanResult.status).toBe('clean');
    expect(partialResult.status).toBe('incomplete');
    expect(partialResult.evidenceLevel).toBeNull();
  });
});
