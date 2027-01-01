import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';
import {
  detectAriaSetPositionCollisions,
  type AriaSetPositionMember,
} from '../src/aria-set-position-collisions.js';

type ExpectedResult = ReturnType<typeof detectAriaSetPositionCollisions>;
type Diagnostic = ExpectedResult['diagnostics'][number];

type Case = {
  id: string;
  provenance: AriaExecutionProvenance;
  mappings: { version: string; rules: AriaRuleMapping[] };
  rule: string;
  members: AriaSetPositionMember[];
  expected: ExpectedResult;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/set-position-witnesses-v1/corpus.json', import.meta.url),
);

const requiredIds = [
  'incomplete-set-collision',
  'repeated-member-observation-clean',
  'repeated-member-with-collision',
  'separate-hierarchy-levels-clean',
  'sibling-lists-clean',
  'three-way-collision',
  'unmapped-rule-collision',
  'virtualized-gaps-clean',
];

function witnessKeys(caseId: string, diagnostics: readonly Diagnostic[]): string[] {
  const keys: string[] = [];
  for (const diagnostic of diagnostics) {
    for (const witness of diagnostic.witnesses) {
      keys.push(
        JSON.stringify([
          caseId,
          diagnostic.rule,
          diagnostic.location,
          diagnostic.mapping,
          diagnostic.findingType ?? null,
          diagnostic.wcag,
          diagnostic.evidenceLevel,
          diagnostic.evidence,
          diagnostic.ownerId,
          diagnostic.levelId,
          diagnostic.position,
          witness.memberId,
          witness.location,
        ]),
      );
    }
  }
  return keys;
}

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

describe('ARIA set position witnesses corpus v1', () => {
  it('matches every independent expected record and scores exact case-witness labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredIds].sort());

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const result = detectAriaSetPositionCollisions(
        item.provenance,
        item.mappings,
        item.rule,
        item.members,
      );
      expect(result, item.id).toEqual(item.expected);
      expected.push(...witnessKeys(item.id, item.expected.diagnostics));
      actual.push(...witnessKeys(item.id, result.diagnostics));
    }

    const result = score(expected, actual);
    console.info('ARIA set position witness scores', result);
    expect(result).toEqual({
      truePositives: 9,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const threeWay = corpus.cases.find((item) => item.id === 'three-way-collision');
    expect(threeWay?.expected.diagnostics[0]?.witnesses).toHaveLength(3);
    expect(
      corpus.cases.find((item) => item.id === 'virtualized-gaps-clean')?.expected.diagnostics,
    ).toEqual([]);
    expect(
      corpus.cases.find((item) => item.id === 'separate-hierarchy-levels-clean')?.expected
        .diagnostics,
    ).toEqual([]);
    expect(
      corpus.cases.find((item) => item.id === 'sibling-lists-clean')?.expected.diagnostics,
    ).toEqual([]);
    expect(
      corpus.cases.find((item) => item.id === 'repeated-member-observation-clean')?.expected
        .diagnostics,
    ).toEqual([]);
    expect(
      corpus.cases.find((item) => item.id === 'unmapped-rule-collision')?.expected.diagnostics[0],
    ).toMatchObject({ mapping: 'unmapped', wcag: [] });

    // Duplicates count once per matching expected witness; an extra copy is a false positive.
    expect(score(expected, [...actual, actual[0]!])).toEqual({
      truePositives: 9,
      falsePositives: 1,
      misses: 0,
      precision: 0.9,
      recall: 1,
    });

    // Negative control: change one witness in three-way-collision and verify both miss and extra.
    const mutatedExpected = [...expected];
    const targetDiagnostic = threeWay!.expected.diagnostics[0]!;
    const targetWitness = targetDiagnostic.witnesses[1]!;
    const targetKey = JSON.stringify([
      'three-way-collision',
      targetDiagnostic.rule,
      targetDiagnostic.location,
      targetDiagnostic.mapping,
      targetDiagnostic.findingType ?? null,
      targetDiagnostic.wcag,
      targetDiagnostic.evidenceLevel,
      targetDiagnostic.evidence,
      targetDiagnostic.ownerId,
      targetDiagnostic.levelId,
      targetDiagnostic.position,
      targetWitness.memberId,
      targetWitness.location,
    ]);
    const replacementKey = JSON.stringify([
      'three-way-collision',
      targetDiagnostic.rule,
      targetDiagnostic.location,
      targetDiagnostic.mapping,
      targetDiagnostic.findingType ?? null,
      targetDiagnostic.wcag,
      targetDiagnostic.evidenceLevel,
      targetDiagnostic.evidence,
      targetDiagnostic.ownerId,
      targetDiagnostic.levelId,
      targetDiagnostic.position,
      'item-z',
      targetWitness.location,
    ]);
    mutatedExpected[mutatedExpected.indexOf(targetKey)] = replacementKey;
    expect(score(mutatedExpected, actual)).toEqual({
      truePositives: 8,
      falsePositives: 1,
      misses: 1,
      precision: 8 / 9,
      recall: 8 / 9,
    });
  });
});
