import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaRoleStateContracts,
  type AriaRoleStateDiagnostic,
  type AriaRoleStateContractInput,
} from '../src/aria-role-state-contracts.js';

type Corpus = {
  version: number;
  mapping: AriaRoleStateContractInput['mapping'];
  elements: AriaRoleStateContractInput['elements'];
  expected: AriaRoleStateDiagnostic[];
  expectedStatus: 'complete' | 'incomplete';
  expectedIncompleteElements: number;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/role-state-contract-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const diagnosticKey = (diagnostic: AriaRoleStateDiagnostic) =>
  JSON.stringify([
    diagnostic.code,
    diagnostic.role,
    diagnostic.location,
    diagnostic.attribute ?? null,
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

describe('ARIA role state contract corpus v1', () => {
  it('replays exact labels and scores one-to-one diagnostic matches', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);

    const result = evaluateAriaRoleStateContracts({
      mapping: corpus.mapping,
      elements: corpus.elements,
    });
    expect(result.mappingVersion).toBe('accessfirst-role-state-v1');
    expect(result.status).toBe(corpus.expectedStatus);
    expect(result.incompleteElements).toBe(corpus.expectedIncompleteElements);
    expect(result.diagnostics).toEqual(corpus.expected);

    const expected = corpus.expected.map(diagnosticKey);
    const actual = result.diagnostics.map(diagnosticKey);
    expect(score(expected, actual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const wrongLabel = [...expected];
    wrongLabel[0] = JSON.stringify([
      'missing_required_attribute',
      'switch',
      { path: 'src/widgets.tsx', line: 20, column: 6 },
      'aria-checked',
      ['4.1.2'],
      'static_tool',
      { source: 'static_tool', tier: 0 },
    ]);
    expect(score(wrongLabel, actual)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 1,
      precision: 0.75,
      recall: 0.75,
    });

    expect(corpus.elements[0]?.location).toMatchObject({ line: 20, column: 5 });
    expect(corpus.elements[1]?.location).toMatchObject({ line: 20, column: 40 });
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'prohibited_attribute',
        location: { path: 'src/widgets.tsx', line: 21, column: 5 },
      }),
    );
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({
        code: 'missing_required_attribute',
        location: { path: 'src/widgets.tsx', line: 21, column: 5 },
      }),
    );
  });
});
