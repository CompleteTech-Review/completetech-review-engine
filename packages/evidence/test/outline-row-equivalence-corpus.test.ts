import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinOutlineRowCollapse,
  GHERKIN_OUTLINE_ROW_COLLAPSE_VERSION,
  type GherkinRowCollapseGroup,
  type GherkinRowCollapseSkippedOutline,
} from '../src/gherkin-outline-row-collapse.js';

type GroupLabel = GherkinRowCollapseGroup & { caseId: string };
type CorpusCase = {
  id: string;
  input: Parameters<typeof analyzeGherkinOutlineRowCollapse>[0];
  expected: {
    collapseGroups: GroupLabel[];
    skippedOutlines: GherkinRowCollapseSkippedOutline[];
  };
};

const path = new URL(
  '../../../fixtures/evaluation/outline-row-equivalence-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};

function score(expected: readonly GroupLabel[], actual: readonly GroupLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const group of actual) {
    // Consume one complete label, including its scope and every row coordinate.
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, group));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay({ id, input, expected }: CorpusCase): GroupLabel[] {
  const result = analyzeGherkinOutlineRowCollapse(input);
  const serialized = JSON.stringify(result);
  for (const outline of input.outlines) {
    const privateText = [
      ...outline.steps.map((step) => step.text),
      ...outline.examples.flatMap(({ headers, rows }) => [
        ...headers,
        ...rows.flatMap((row) => row.cells),
      ]),
    ];
    // Each expanded step contains a cell. Preserve JSON escapes for embedded newlines.
    for (const value of privateText) {
      const fragment = JSON.stringify(value).slice(1, -1);
      expect(serialized.includes(fragment), `${id} exposed input text`).toBe(false);
    }
  }
  expect(Object.keys(result).sort(), id).toEqual(['collapseGroups', 'skippedOutlines', 'version']);
  expect(result.version, id).toBe(corpus.checkerVersion);
  expect(result.skippedOutlines, id).toStrictEqual(expected.skippedOutlines);
  return result.collapseGroups.map((group) => ({ ...group, caseId: id }));
}

describe('SpecTrace outline row equivalence corpus v1', () => {
  it('pins the checker and the complete inventory of cases', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('outline-row-equivalence-corpus-v1');
    expect(corpus.agentId).toBe('spectrace');
    expect(corpus.checkerVersion).toBe(GHERKIN_OUTLINE_ROW_COLLAPSE_VERSION);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'equal-steps-separate-scopes',
      'literal-duplicates',
      'repeated-placeholder-across-blocks',
      'step-boundaries',
      'step-order',
      'unsupported-argument',
      'unused-column-and-ragged-sibling',
    ]);
  });

  it('scores exact groups one to one across seeded and clean cases', () => {
    const expected: GroupLabel[] = [];
    const actual: GroupLabel[] = [];
    for (const entry of corpus.cases) {
      const labels = entry.expected.collapseGroups;
      for (const label of labels) {
        expect(label.caseId).toBe(entry.id);
        expect(label.evidenceLevel).toBe('model_inferred');
      }
      const observed = replay(entry);
      expect(score(labels, observed), entry.id).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      expected.push(...labels);
      actual.push(...observed);
    }

    const metrics = score(expected, actual);
    console.info('Collapsed groups', metrics);
    expect(actual.flatMap((group) => group.rows)).toHaveLength(12);
    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts one miss and one extra when a ragged row replaces a group member', () => {
    const entry = corpus.cases.find(({ id }) => id === 'unused-column-and-ragged-sibling')!;
    const substituted = entry.expected.collapseGroups.map((label) => ({
      ...label,
      rows: label.rows.map((row) => (row.rowLine === 13 ? { ...row, rowLine: 11 } : row)),
    }));
    expect(score(substituted, replay(entry))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('rejects a changed scope and consumes a label only once', () => {
    const entry = corpus.cases.find(({ id }) => id === 'repeated-placeholder-across-blocks')!;
    const labels = entry.expected.collapseGroups;
    const actual = replay(entry);
    const changedScope = labels.map((label) => ({
      ...label,
      references: label.references.map((ref) =>
        ref.kind === 'project_requirement' ? { ...ref, identifier: 'cedar/plan/LBL-4' } : ref,
      ),
    }));
    expect(score(changedScope, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    expect(score(labels, [...actual, ...actual])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
