import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { normalizeMarkdownLintEvidence } from '../src/markdown-lint-evidence.js';

type Label = {
  ruleId: string;
  path: string;
  startLine: number;
  endLine: number;
  change: 'changed_line' | 'changed_file' | 'unchanged_file';
};
type CorpusCase = {
  id: string;
  description: string;
  origin?: 'executed' | 'caller_claimed';
  reviewedFiles?: string[];
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  diagnostics?: {
    path: string;
    ruleId: string;
    startLine: number;
    endLine?: number;
    [extra: string]: unknown;
  }[];
  expected: Label[];
  expectedStatus: 'findings' | 'clean' | 'unavailable' | 'rejected';
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  normalizer: string;
  trustedProvenance: { toolName: 'markdownlint'; toolVersion: string; tier: 0 };
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/markdown-lint-coverage-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const REQUIRED_CASE_IDS = [
  'multiline-warning-crosses-second-hunk',
  'reviewed-unchanged-file-diagnostic',
  'complete-empty-review',
  'missing-reviewed-file-inventory',
  'missing-diagnostic-output',
  'caller-claimed-execution',
] as const;

function identity(label: Label): string {
  return JSON.stringify([label.ruleId, label.path, label.startLine, label.endLine, label.change]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(identity(label));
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
  expect(corpus.corpusId).toBe('markdown-lint-coverage-corpus-v1');
  expect(corpus.agentId).toBe('docsmith');
  expect(corpus.normalizer).toBe('normalizeMarkdownLintEvidence');
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...REQUIRED_CASE_IDS].sort());
  for (const entry of corpus.cases) {
    if (entry.expectedStatus === 'unavailable' || entry.expectedStatus === 'rejected') {
      expect(entry.expected).toEqual([]);
    }
  }
  return corpus;
}

function replay(entry: CorpusCase, provenance: Corpus['trustedProvenance']) {
  return normalizeMarkdownLintEvidence({
    provenance,
    origin: entry.origin ?? 'executed',
    changedFiles: entry.changedFiles,
    ...(entry.reviewedFiles === undefined ? {} : { reviewedFiles: entry.reviewedFiles }),
    ...(entry.diagnostics === undefined ? {} : { diagnostics: entry.diagnostics }),
  });
}

describe('DocSmith markdownlint coverage corpus v1', () => {
  it('replays exact cases, matches independent labels one to one, and separates unavailable evidence', () => {
    const corpus = loadCorpus();
    const actualScored: Label[] = [];
    const expectedScored: Label[] = [];
    let cleanCases = 0;
    let unavailableCases = 0;
    let rejectedCases = 0;

    for (const entry of corpus.cases) {
      if (entry.expectedStatus === 'rejected') {
        rejectedCases++;
        expect(() => replay(entry, corpus.trustedProvenance), entry.id).toThrow(
          'invalid_provenance',
        );
        continue;
      }

      const result = replay(entry, corpus.trustedProvenance);
      expect(result.coverage).toBe(
        entry.expectedStatus === 'unavailable' ? 'unavailable' : 'complete',
      );
      expect(result.status).toBe(entry.expectedStatus);
      if (entry.expectedStatus === 'unavailable') {
        unavailableCases++;
        expect(result.reviewedFileCount).toBeNull();
        expect(result.reviewedFiles).toEqual([]);
        expect(result.diagnostics).toEqual([]);
        continue;
      }
      if (result.status === 'clean') cleanCases++;

      const actual = result.diagnostics.map(({ ruleId, path, startLine, endLine, change }) => ({
        ruleId,
        path,
        startLine,
        endLine,
        change: change as Label['change'],
      }));
      expect(scoreOneToOne(entry.expected, actual), entry.id).toEqual({
        truePositives: entry.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: entry.expected.length,
        recallDenominator: entry.expected.length,
        precision: entry.expected.length ? 1 : null,
        recall: entry.expected.length ? 1 : null,
      });
      expect(JSON.stringify(result)).not.toMatch(
        /PRIVATE EXCERPT|PRIVATE FIX|Long line|Rewrite this/u,
      );
      expectedScored.push(...entry.expected);
      actualScored.push(...actual);
    }

    expect(scoreOneToOne(expectedScored, actualScored)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect({ cleanCases, unavailableCases, rejectedCases }).toEqual({
      cleanCases: 1,
      unavailableCases: 2,
      rejectedCases: 1,
    });
  });

  it('does not let one duplicate diagnostic satisfy two labels', () => {
    const label: Label = {
      ruleId: 'MD013',
      path: 'docs/guide.md',
      startLine: 10,
      endLine: 14,
      change: 'changed_line',
    };
    expect(scoreOneToOne([label, label], [label])).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 0.5,
    });
    expect(scoreOneToOne([label], [label, label])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
