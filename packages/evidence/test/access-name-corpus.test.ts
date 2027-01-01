import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluateAriaAccessibleNameCoverage } from '../src/aria-accessible-name-coverage.js';
import type { AriaRuleDiagnostic } from '../src/aria-rule-evidence.js';

type CorpusCase = {
  id: string;
  provenance: { status: string; tool: string; toolVersion: string };
  mappings: {
    version: string;
    rules: {
      tool: string;
      toolVersion: string;
      rule: string;
      findingType: 'aria' | 'semantics';
      wcag: string[];
    }[];
  };
  observations: {
    rule: string;
    nameRequired: true;
    nameStatus: 'missing' | 'resolved' | 'indeterminate' | 'unavailable' | 'unsupported';
    location: AriaRuleDiagnostic['location'];
  }[];
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  expected: AriaRuleDiagnostic[];
  inconclusive: number;
  unchanged: number;
  unavailable?: boolean;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/access-name-corpus-v1/corpus.json', import.meta.url),
);
const identity = (item: AriaRuleDiagnostic) =>
  JSON.stringify([item.rule, item.location.path, item.location.line, item.location.column ?? null]);
function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('accessible button name corpus v1', () => {
  it('matches every independent case label and scores exact confirmed locations', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'corrected-button',
        'indeterminate-name',
        'missing-name-at-boundary',
        'mismatched-rule-mapping',
        'unchanged-line-observation',
        'unavailable-provenance',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      if (item.unavailable) {
        unavailableCases++;
        expect(() =>
          evaluateAriaAccessibleNameCoverage(
            item.provenance as never,
            item.mappings,
            item.observations,
            item.changedFiles,
          ),
        ).toThrow('invalid normalized input');
        continue;
      }
      const result = evaluateAriaAccessibleNameCoverage(
        item.provenance as never,
        item.mappings,
        item.observations,
        item.changedFiles,
      );
      expect(result.diagnostics, item.id).toEqual(item.expected);
      expect(result.inconclusive, item.id).toBe(item.inconclusive);
      expect(result.unchanged, item.id).toBe(item.unchanged);
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.evidenceLevel, item.id).toBe('static_tool');
        expect(diagnostic.evidence, item.id).toEqual({ source: 'static_tool', tier: 0 });
      }
      expected.push(...item.expected.filter(({ mapping }) => mapping === 'mapped').map(identity));
      actual.push(
        ...result.diagnostics.filter(({ mapping }) => mapping === 'mapped').map(identity),
      );
    }

    expect(unavailableCases).toBe(1);
    expect(score(expected, actual)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const wrongLabel = [...expected];
    wrongLabel[0] = JSON.stringify(['button-name', 'src/components/actions.tsx', 13, null]);
    expect(score(wrongLabel, actual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(
      corpus.cases.find(({ id }) => id === 'mismatched-rule-mapping')?.expected[0],
    ).toMatchObject({
      mapping: 'unmapped',
      wcag: [],
    });
  });
});
