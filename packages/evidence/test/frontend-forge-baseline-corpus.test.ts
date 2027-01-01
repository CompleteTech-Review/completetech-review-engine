import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectFrameworkLintEvidence } from '../src/framework-lint-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';

type Label = { ruleId: string; path: string; line: number };
type ParseErrorLabel = { path: string; line: number };
type CorpusCase = {
  id: string;
  report: unknown;
  changedFiles: ChangedFile[];
  expected: Label[];
  expectedParseErrors: ParseErrorLabel[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/frontend-forge-baseline-v1/corpus.json', import.meta.url),
);
const provenance = { toolName: 'eslint', toolVersion: '10.0', tier: 0 as const };
const key = (item: Label) => JSON.stringify([item.ruleId, item.path, item.line]);
const parseKey = (item: ParseErrorLabel) => JSON.stringify([item.path, item.line]);

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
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

const readCorpus = () =>
  JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    selectedRules: string[];
    cases: CorpusCase[];
  };

describe('FrontendForge baseline corpus v1', () => {
  it('runs all independently labeled reports and scores rule/source locations', () => {
    const corpus = readCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'seeded-hooks',
        'seeded-accessibility',
        'selected-on-changed-file',
        'unrelated-diagnostics',
        'parser-error',
        'corrected',
        'clean-head',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const result = projectFrameworkLintEvidence(
        Buffer.from(JSON.stringify(item.report)),
        provenance,
        item.changedFiles,
        { origin: 'executed', ruleIds: corpus.selectedRules },
      );
      const found = result.diagnostics.map((diagnostic) =>
        key({ ruleId: diagnostic.ruleId!, path: diagnostic.path, line: diagnostic.startLine! }),
      );
      const labeled = item.expected.map(key);
      expect(found.sort(), `${item.id} diagnostics`).toEqual(labeled.toSorted());
      expected.push(...labeled);
      actual.push(...found);

      const parseErrors = result.parseErrors.map((error) =>
        parseKey({ path: error.path, line: error.startLine! }),
      );
      expect(parseErrors.sort(), `${item.id} parse errors`).toEqual(
        item.expectedParseErrors.map(parseKey).toSorted(),
      );
    }

    const result = score(expected, actual);
    console.info('FrontendForge selected-rule location scores', result);
    expect(result).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const perturbed = [...expected];
    perturbed[0] = JSON.stringify(['react/hooks', 'src/Widget.tsx', 99]);
    expect(score(perturbed, actual)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 3 / 4,
      recall: 3 / 4,
    });
  });

  it('does not treat a caller-claimed ESLint report as executed evidence', () => {
    const item = readCorpus().cases.find(({ id }) => id === 'seeded-hooks')!;
    const result = projectFrameworkLintEvidence(
      Buffer.from(JSON.stringify(item.report)),
      provenance,
      item.changedFiles,
      { origin: 'caller_claimed', ruleIds: ['react/hooks'] },
    );
    expect(result).toMatchObject({
      origin: 'caller_claimed',
      source: 'model',
      evidenceLevel: 'model_inferred',
    });
  });
});
