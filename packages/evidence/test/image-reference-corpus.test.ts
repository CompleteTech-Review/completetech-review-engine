import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DOC_IMAGE_TARGETS_VERSION,
  validateDocImageTargets,
  type DocImageAsset,
  type DocImageLink,
  type DocImageTargetDiagnosticCode,
} from '../src/doc-image-targets.js';

type Classification = 'determinate' | 'unknown';
type Observation = {
  caseId: string;
  classification: Classification;
  code: DocImageTargetDiagnosticCode;
  linkIndex: number;
  sourcePath: string;
  line: number;
};
type CorpusCase = {
  id: string;
  description: string;
  inventory: {
    complete: boolean;
    files: DocImageAsset[];
  };
  links: DocImageLink[];
  sensitiveMarkers: string[];
  expected: Observation[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  validatorVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/image-reference-corpus-v1/corpus.json', import.meta.url),
);
const REQUIRED_CASE_IDS = [
  'renamed-directory',
  'equal-basenames',
  'percent-encoded-spaces',
  'query-and-fragment-variants',
  'valid-path-now-non-image',
  'omitted-inventory-entry',
  'incomplete-and-unknown-kinds',
  'external-urls-and-invalid-escape',
] as const;
const UNKNOWN_CODES = new Set<DocImageTargetDiagnosticCode>([
  'incomplete-inventory',
  'unknown-kind',
]);

function identity(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.classification,
    observation.code,
    observation.linkIndex,
    observation.sourcePath,
    observation.line,
  ]);
}

function classifyCode(code: DocImageTargetDiagnosticCode): Classification {
  return UNKNOWN_CODES.has(code) ? 'unknown' : 'determinate';
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identity(observation));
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('image-reference-corpus-v1');
  expect(corpus.agentId).toBe('docsmith');
  expect(corpus.validatorVersion).toBe(DOC_IMAGE_TARGETS_VERSION);
  expect(corpus.scope).toMatch(/external urls are ignored and never fetched/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    expect(entry.sensitiveMarkers.length).toBeGreaterThan(0);
    for (const label of entry.expected) {
      expect(label.caseId).toBe(entry.id);
      expect(label.classification).toBe(classifyCode(label.code));
      expect(label.linkIndex).toBeGreaterThanOrEqual(0);
      expect(label.linkIndex).toBeLessThan(entry.links.length);
      expect(label.sourcePath).toBe(entry.links[label.linkIndex]!.sourcePath);
      expect(label.line).toBe(entry.links[label.linkIndex]!.line);
    }
  }
  return corpus;
}

function observe(
  caseId: string,
  result: ReturnType<typeof validateDocImageTargets>,
): Observation[] {
  return result.diagnostics.map((diagnostic) => ({
    caseId,
    classification: classifyCode(diagnostic.code),
    code: diagnostic.code,
    linkIndex: diagnostic.linkIndex,
    sourcePath: diagnostic.sourcePath,
    line: diagnostic.line,
  }));
}

describe('DocSmith local documentation image reference corpus v1', () => {
  it('replays every case deterministically with exact attribution, redaction, and separate unknown reporting', () => {
    const corpus = loadCorpus();
    const expectedDeterminateAll: Observation[] = [];
    const actualDeterminateAll: Observation[] = [];
    const expectedUnknownAll: Observation[] = [];
    const actualUnknownAll: Observation[] = [];

    for (const entry of corpus.cases) {
      const input = { inventory: entry.inventory, links: entry.links };
      const result = validateDocImageTargets(input);
      expect(result).toEqual(validateDocImageTargets(input));
      expect(result.validatorVersion).toBe(DOC_IMAGE_TARGETS_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');

      const serialized = JSON.stringify(result);
      for (const marker of entry.sensitiveMarkers) {
        expect(serialized, `${entry.id}: raw marker leaked: ${marker}`).not.toContain(marker);
      }
      for (const link of entry.links) {
        expect(serialized, `${entry.id}: raw destination leaked`).not.toContain(link.destination);
      }

      const actual = observe(entry.id, result);
      const expectedDeterminate = entry.expected.filter(
        (item) => item.classification === 'determinate',
      );
      const actualDeterminate = actual.filter((item) => item.classification === 'determinate');
      const expectedUnknown = entry.expected.filter((item) => item.classification === 'unknown');
      const actualUnknown = actual.filter((item) => item.classification === 'unknown');

      expect(
        scoreOneToOne(expectedDeterminate, actualDeterminate),
        `${entry.id}: determinate diagnostics`,
      ).toEqual({
        truePositives: expectedDeterminate.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expectedDeterminate.length,
        recallDenominator: expectedDeterminate.length,
        precision: expectedDeterminate.length ? 1 : null,
        recall: expectedDeterminate.length ? 1 : null,
      });

      expect(
        scoreOneToOne(expectedUnknown, actualUnknown),
        `${entry.id}: unknown diagnostics`,
      ).toMatchObject({
        truePositives: expectedUnknown.length,
        falsePositives: 0,
        falseNegatives: 0,
      });

      expectedDeterminateAll.push(...expectedDeterminate);
      actualDeterminateAll.push(...actualDeterminate);
      expectedUnknownAll.push(...expectedUnknown);
      actualUnknownAll.push(...actualUnknown);
    }

    expect(scoreOneToOne(expectedDeterminateAll, actualDeterminateAll)).toEqual({
      truePositives: 10,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 10,
      recallDenominator: 10,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedUnknownAll, actualUnknownAll)).toMatchObject({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(actualUnknownAll.map((item) => item.code).sort()).toEqual([
      'incomplete-inventory',
      'unknown-kind',
      'unknown-kind',
    ]);
  });

  it('fails scoring when a determinate positive is missed', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'renamed-directory')!;
    const actual = observe(
      entry.id,
      validateDocImageTargets({ inventory: entry.inventory, links: entry.links }),
    );
    const missed = actual.slice(0, -1);
    const score = scoreOneToOne(entry.expected, missed);
    expect(score).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 1,
      precisionDenominator: 0,
      recallDenominator: 1,
      precision: null,
      recall: 0,
    });
    expect(() =>
      expect(score).toMatchObject({ falsePositives: 0, falseNegatives: 0, recall: 1 }),
    ).toThrow();
  });

  it('fails scoring when a spurious determinate result is emitted', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'valid-path-now-non-image')!;
    const actual = observe(
      entry.id,
      validateDocImageTargets({ inventory: entry.inventory, links: entry.links }),
    );
    const spurious: Observation = {
      caseId: entry.id,
      classification: 'determinate',
      code: 'missing-file',
      linkIndex: 0,
      sourcePath: entry.links[0]!.sourcePath,
      line: entry.links[0]!.line,
    };
    const score = scoreOneToOne(entry.expected, [...actual, spurious]);
    expect(score).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 1,
      precision: 0.5,
      recall: 1,
    });
    expect(() =>
      expect(score).toMatchObject({ falsePositives: 0, falseNegatives: 0, precision: 1 }),
    ).toThrow();
  });

  it('fails scoring when source line or link index attribution drifts', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find((item) => item.id === 'omitted-inventory-entry')!;
    const actual = observe(
      entry.id,
      validateDocImageTargets({ inventory: entry.inventory, links: entry.links }),
    );
    const driftedLine = actual.map((item) => ({ ...item, line: item.line + 1 }));
    const driftedIndex = actual.map((item) => ({ ...item, linkIndex: 0 }));

    expect(scoreOneToOne(entry.expected, driftedLine)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(scoreOneToOne(entry.expected, driftedIndex)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
