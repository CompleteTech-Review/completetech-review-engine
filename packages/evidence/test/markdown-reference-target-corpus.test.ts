import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MARKDOWN_REFERENCE_TARGETS_VERSION,
  validateMarkdownReferenceTargets,
  type MarkdownReferenceTargetDefinition,
} from '../src/markdown-reference-targets.js';
import type { MarkdownReferenceUse } from '../src/markdown-reference-resolution.js';
import type { DocFile } from '../src/internal-doc-links.js';

type Diagnostic = {
  code:
    | 'missing-definition'
    | 'ambiguous-definition'
    | 'incomplete-inventory'
    | 'missing-file'
    | 'missing-anchor'
    | 'unknown-anchors'
    | 'invalid-destination';
  documentPath: string;
  line: number;
  definitionDocumentPath?: string;
  definitionLine?: number;
};
type CorpusCase = {
  id: string;
  complete: boolean;
  uses: MarkdownReferenceUse[];
  definitions: MarkdownReferenceTargetDefinition[];
  files: DocFile[];
  expected: Diagnostic[];
  definitionCoordinates: Pick<
    Diagnostic,
    'documentPath' | 'line' | 'definitionDocumentPath' | 'definitionLine'
  >[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  validatorVersion: string;
  scope: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/markdown-reference-target-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function identity(diagnostic: Diagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.documentPath,
    diagnostic.line,
    diagnostic.definitionDocumentPath ?? null,
    diagnostic.definitionLine ?? null,
  ]);
}

function scoreOneToOne(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identity(item));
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('markdown-reference-target-corpus-v1');
  expect(corpus.validatorVersion).toBe(MARKDOWN_REFERENCE_TARGETS_VERSION);
  expect(corpus.scope).toMatch(/URL requests are excluded/i);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
    [
      'relative-targets-and-document-scoped-labels',
      'ambiguous-and-missing-definitions',
      'incomplete-inventory-does-not-check-targets',
    ].sort(),
  );
  return corpus;
}

describe('Markdown reference target evaluation corpus v1', () => {
  it('replays every local tree and scores exact diagnostics one to one', () => {
    const corpus = loadCorpus();
    const expectedAll: Diagnostic[] = [];
    const actualAll: Diagnostic[] = [];

    for (const entry of corpus.cases) {
      const result = validateMarkdownReferenceTargets({
        complete: entry.complete,
        uses: entry.uses,
        definitions: entry.definitions,
        files: entry.files,
      });
      expect(result.validatorVersion).toBe(MARKDOWN_REFERENCE_TARGETS_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(scoreOneToOne(entry.expected, result.diagnostics), entry.id).toEqual({
        truePositives: entry.expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: entry.expected.length ? 1 : null,
        recall: entry.expected.length ? 1 : null,
      });

      const actualDefinitionCoordinates = result.diagnostics
        .filter((diagnostic) => 'definitionDocumentPath' in diagnostic)
        .map(({ documentPath, line, definitionDocumentPath, definitionLine }) => ({
          documentPath,
          line,
          definitionDocumentPath,
          definitionLine,
        }));
      expect(actualDefinitionCoordinates, `${entry.id}: definition coordinates`).toEqual(
        entry.definitionCoordinates,
      );
      expectedAll.push(...entry.expected);
      actualAll.push(...result.diagnostics);
    }

    expect(scoreOneToOne(expectedAll, actualAll)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a deliberately wrong label as one false positive and one miss', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(
      ({ id }) => id === 'relative-targets-and-document-scoped-labels',
    );
    expect(entry).toBeDefined();
    const actual = validateMarkdownReferenceTargets({
      complete: entry!.complete,
      uses: entry!.uses,
      definitions: entry!.definitions,
      files: entry!.files,
    }).diagnostics;
    const wrongLabels = entry!.expected.map((item, index) =>
      index === 0 ? { ...item, code: 'missing-anchor' as const } : item,
    );
    expect(scoreOneToOne(wrongLabels, actual)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
