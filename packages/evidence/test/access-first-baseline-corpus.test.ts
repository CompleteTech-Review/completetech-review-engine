import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  mapAriaRuleEvidence,
  type AriaRuleDiagnostic,
  type AriaExecutionProvenance,
  type AriaObservation,
  type AriaRuleMapping,
} from '../src/aria-rule-evidence.js';

type Case = {
  id: string;
  provenance: AriaExecutionProvenance;
  mappings: { version: string; rules: AriaRuleMapping[] };
  observations: AriaObservation[];
  expected: AriaRuleDiagnostic[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/access-first-baseline-v1/corpus.json', import.meta.url),
);
const diagnosticKey = (diagnostic: AriaRuleDiagnostic) =>
  JSON.stringify([
    diagnostic.rule,
    diagnostic.location,
    diagnostic.mapping,
    diagnostic.findingType ?? null,
    diagnostic.wcag,
    diagnostic.evidenceLevel,
    diagnostic.evidence,
  ]);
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

describe('AccessFirst mapping baseline corpus v1', () => {
  it('matches every independent label and scores exact rule assignments', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'changed-tool-version',
        'clean-report',
        'seeded-aria-name',
        'seeded-semantics-multiple-criteria',
        'similar-rule-name',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const result = mapAriaRuleEvidence(item.provenance, item.mappings, item.observations);
      expect(result.mappingVersion, item.id).toBe(item.mappings.version);
      expect(result.diagnostics, item.id).toEqual(item.expected);
      expected.push(...item.expected.map(diagnosticKey));
      actual.push(...result.diagnostics.map(diagnosticKey));
    }

    const result = score(expected, actual);
    console.info('AccessFirst exact mapping scores', result);
    expect(result).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(corpus.cases.find((item) => item.id === 'clean-report')?.expected).toEqual([]);
    expect(corpus.cases.find((item) => item.id === 'similar-rule-name')?.expected[0]).toMatchObject(
      { mapping: 'unmapped', wcag: [] },
    );
    expect(
      corpus.cases.find((item) => item.id === 'changed-tool-version')?.expected[0],
    ).toMatchObject({ mapping: 'unmapped', wcag: [] });

    const changedLabel = [...expected];
    const first = corpus.cases.find((item) => item.id === 'seeded-aria-name')?.expected[0];
    expect(first).toBeDefined();
    changedLabel[changedLabel.indexOf(diagnosticKey(first!))] = JSON.stringify([
      'aria/name-required',
      { path: 'src/components/dialog.tsx', line: 19, column: 5, endLine: 19, endColumn: 24 },
      'mapped',
      'aria',
      ['1.3.1', '4.1.2'],
      'static_tool',
      { source: 'static_tool', tier: 0 },
    ]);
    expect(score(changedLabel, actual)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });
  });
});
