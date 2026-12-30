import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseEnumExpansions } from '../src/openapi-response-enum-expansion.js';

type Diagnostic = {
  code: 'expanded-response-enum';
  path: string;
  method: string;
  status: string;
  property: string;
  addedValues: string[];
  addedCount: number;
  evidenceLevel: 'static_tool';
};
type ExpectedDiagnostic = Diagnostic | { code: 'inconclusive' };

type Case = {
  id: string;
  before: unknown;
  after: unknown;
  expected: { status: 'complete' | 'inconclusive'; diagnostics: ExpectedDiagnostic[] };
};

const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/response-enum-growth-corpus-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };

function diagnosticKey(diagnostic: Diagnostic): string {
  return JSON.stringify([
    diagnostic.path,
    diagnostic.method,
    diagnostic.status,
    diagnostic.property,
    diagnostic.addedValues,
    diagnostic.addedCount,
    diagnostic.evidenceLevel,
  ]);
}

function isExpansionDiagnostic(diagnostic: { code: string }): diagnostic is Diagnostic {
  return diagnostic.code === 'expanded-response-enum';
}

function assertExactDiagnostics(expected: Diagnostic[], actual: Diagnostic[]): void {
  const expectedKeys = expected.map(diagnosticKey).sort();
  const actualKeys = actual.map(diagnosticKey).sort();
  if (JSON.stringify(expectedKeys) !== JSON.stringify(actualKeys)) {
    throw new Error('diagnostics differ from independent corpus labels');
  }
}

function score(expected: string[], predicted: string[]) {
  const expectedSet = new Set(expected);
  const predictedSet = new Set(predicted);
  const truePositives = [...predictedSet].filter((item) => expectedSet.has(item)).length;
  return {
    truePositives,
    falsePositives: predictedSet.size - truePositives,
    falseNegatives: expectedSet.size - truePositives,
    precision: predictedSet.size === 0 ? 1 : truePositives / predictedSet.size,
    recall: expectedSet.size === 0 ? 1 : truePositives / expectedSet.size,
  };
}

describe('response enum growth corpus v1', () => {
  it('replays exact labels and scores determinate cases', () => {
    expect(corpus.version).toBe(1);
    const expectedPositive: string[] = [];
    const predictedPositive: string[] = [];
    let unknownCases = 0;

    for (const fixture of corpus.cases) {
      let result;
      try {
        result = compareOpenApiResponseEnumExpansions(fixture.before, fixture.after);
      } catch (error) {
        throw new Error(`case ${fixture.id}: comparator threw`, { cause: error });
      }
      expect(result.status, fixture.id).toBe(fixture.expected.status);
      expect(result.diagnostics, fixture.id).toEqual(fixture.expected.diagnostics);

      if (fixture.expected.status === 'inconclusive') {
        unknownCases += 1;
        continue;
      }
      const expectedDiagnostics = fixture.expected.diagnostics.filter(
        isExpansionDiagnostic,
      ) as Diagnostic[];
      expectedPositive.push(...expectedDiagnostics.map(diagnosticKey));
      predictedPositive.push(
        ...result.diagnostics
          .filter(isExpansionDiagnostic)
          .map((diagnostic) => diagnosticKey(diagnostic as Diagnostic)),
      );
    }

    const metrics = score(expectedPositive, predictedPositive);
    expect(metrics).toEqual({
      truePositives: expectedPositive.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    console.info(
      `response-enum-growth-corpus-v1: cases=${corpus.cases.length}, unknown=${unknownCases}, ` +
        `precision=${metrics.precision.toFixed(3)}, recall=${metrics.recall.toFixed(3)}`,
    );
  });

  it('fails exact evaluation for a missed positive or a spurious result', () => {
    const expected = ['labeled-growth'];
    expect(() => assertExactDiagnostics([], expected as unknown as Diagnostic[])).toThrow(
      'diagnostics differ from independent corpus labels',
    );
    expect(() => assertExactDiagnostics(expected as unknown as Diagnostic[], [])).toThrow(
      'diagnostics differ from independent corpus labels',
    );
  });
});
