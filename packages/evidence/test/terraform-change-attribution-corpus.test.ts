import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectTerraformLintEvidence } from '../src/terraform-lint-evidence.js';
import type { TrustedToolProvenance } from '../src/sarif.js';

type Label = {
  caseId: string;
  ruleId: string;
  path: string;
  startLine: number;
  endLine: number;
  correlation: 'changed' | 'unchanged' | 'uncorrelated';
};
type Case = {
  id: string;
  runName?: string;
  changedFiles: Array<{
    path: string;
    lines: Array<{ start: number; end: number }>;
  }>;
  results: Array<{
    ruleId: string;
    message: string;
    level: 'error' | 'warning' | 'note' | 'none';
    path: string;
    startLine: number;
    endLine: number;
  }>;
  expected: Array<Omit<Label, 'caseId'>>;
  unavailable?: string;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  tool: TrustedToolProvenance;
  cases: Case[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/terraform-change-attribution-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'same-report-diff-a-module-a-changed',
  'same-report-diff-b-module-b-changed',
  'omitted-inventory-file-is-uncorrelated',
  'clean-report',
  'tflint-errors-run-is-not-clean',
] as const;

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('terraform-change-attribution-corpus-v1');
  expect(corpus.tool).toEqual({ toolName: 'tflint', toolVersion: '0.54.0', tier: 0 });
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([...requiredIds].sort());
  return corpus;
}

function sarifFor(item: Case, corpus: Corpus): Buffer {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: item.runName ?? corpus.tool.toolName,
              version: corpus.tool.toolVersion,
            },
          },
          results: item.results.map((result) => ({
            ruleId: result.ruleId,
            message: { text: result.message },
            level: result.level,
            locations: [
              {
                physicalLocation: {
                  artifactLocation: { uri: result.path },
                  region: { startLine: result.startLine, endLine: result.endLine },
                },
              },
            ],
          })),
        },
      ],
    }),
  );
}

function key(label: Label): string {
  return JSON.stringify([
    label.caseId,
    label.ruleId,
    label.path,
    label.startLine,
    label.endLine,
    label.correlation,
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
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

function observedLabels(item: Case, corpus: Corpus): Label[] {
  const result = projectTerraformLintEvidence({
    sarif: sarifFor(item, corpus),
    provenance: corpus.tool,
    inventory: item.changedFiles.map(({ path, lines }) => ({ path, changedRanges: lines })),
  });
  return result.observations.map(({ ruleId, path, startLine, endLine, correlation }) => ({
    caseId: item.id,
    ruleId,
    path,
    startLine,
    endLine,
    correlation,
  }));
}

describe('Terraform change attribution corpus v1', () => {
  it('replays the constant report against sibling module diffs and scores full locations', () => {
    const corpus = loadCorpus();
    const scoreable = corpus.cases.filter((item) => !item.unavailable);
    const expected = scoreable.flatMap((item) =>
      item.expected.map((label) => ({ caseId: item.id, ...label })),
    );
    const actual = scoreable.flatMap((item) => observedLabels(item, corpus));

    const diffA = corpus.cases.find(({ id }) => id === requiredIds[0])!;
    const diffB = corpus.cases.find(({ id }) => id === requiredIds[1])!;
    expect(diffA.results).toEqual(diffB.results);
    expect(diffA.changedFiles.map(({ path }) => path)).toEqual([
      'infra/modules/a/main.tf',
      'infra/modules/b/main.tf',
    ]);
    expect(diffB.changedFiles.map(({ path }) => path)).toEqual([
      'infra/modules/a/main.tf',
      'infra/modules/b/main.tf',
    ]);

    for (const item of scoreable) {
      const labels = observedLabels(item, corpus);
      const caseExpected = item.expected.map((label) => ({ caseId: item.id, ...label }));
      expect(score(caseExpected, labels), `${item.id}: attribution`).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      const projected = projectTerraformLintEvidence({
        sarif: sarifFor(item, corpus),
        provenance: corpus.tool,
        inventory: item.changedFiles.map(({ path, lines }) => ({ path, changedRanges: lines })),
      });
      expect(JSON.stringify(projected)).not.toContain('Synthetic');
      expect(
        projected.observations.every((observation) => observation.evidenceLevel === 'static_tool'),
      ).toBe(true);
    }
    expect(score(expected, actual)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps clean and unavailable runs distinct', () => {
    const corpus = loadCorpus();
    const clean = corpus.cases.find(({ id }) => id === 'clean-report')!;
    expect(observedLabels(clean, corpus)).toEqual([]);
    expect(score([], [])).toMatchObject({ precision: null, recall: null });

    const unavailable = corpus.cases.filter((item) => item.unavailable);
    expect(unavailable.map(({ id }) => id)).toEqual(['tflint-errors-run-is-not-clean']);
    for (const item of unavailable) {
      expect(item.unavailable).toContain('cannot establish a clean run');
      expect(() => observedLabels(item, corpus)).toThrow();
    }
  });

  it('scores a wrong label and a duplicate as errors', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === requiredIds[0])!;
    const expected = item.expected.map((label) => ({ caseId: item.id, ...label }));
    const actual = observedLabels(item, corpus);
    const wrong = [{ ...actual[0]!, ruleId: 'terraform_wrong_rule' }];
    expect(score(expected.slice(0, 1), wrong)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
    const matching = actual.find((label) => key(label) === key(expected[0]!))!;
    expect(score(expected.slice(0, 1), [matching, matching])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
