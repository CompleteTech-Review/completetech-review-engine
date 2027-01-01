import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION,
  compareOpenApiRequestDiscriminatorTargets,
} from '../src/openapi-request-discriminator-targets.js';

type CompareResult = ReturnType<typeof compareOpenApiRequestDiscriminatorTargets>;
type Diagnostic = CompareResult['diagnostics'][number];

type Case = {
  id: string;
  description: string;
  before: unknown;
  after: unknown;
  expected: CompareResult;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/request-discriminator-routing-v1/corpus.json',
    import.meta.url,
  ),
);

const witnessKey = (caseId: string, diagnostic: Diagnostic) => {
  if (diagnostic.code === 'inconclusive') {
    return JSON.stringify([caseId, diagnostic.code]);
  }
  return JSON.stringify([
    caseId,
    diagnostic.code,
    diagnostic.path,
    diagnostic.method,
    diagnostic.propertyName,
    diagnostic.discriminatorValue,
    diagnostic.beforeTarget,
    diagnostic.code === 'changed-request-discriminator-target' ? diagnostic.afterTarget : null,
  ]);
};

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

describe('Request discriminator routing corpus v1', () => {
  it('matches every independent label and scores positive witnesses exactly', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'added-discriminator-tags-and-operation',
        'operation-display-changes-only',
        'removed-explicit-mapping',
        'reordered-alternatives-only',
        'retargeted-explicit-mapping',
        'simultaneous-same-tag-across-methods',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const result = compareOpenApiRequestDiscriminatorTargets(item.before, item.after);
      expect(result.validatorVersion, item.id).toBe(OPENAPI_REQUEST_DISCRIMINATOR_TARGETS_VERSION);
      expect(result, item.id).toEqual(item.expected);
      expected.push(...item.expected.diagnostics.map((d) => witnessKey(item.id, d)));
      actual.push(...result.diagnostics.map((d) => witnessKey(item.id, d)));
    }

    const result = score(expected, actual);
    console.info('Request discriminator routing witness scores', result);
    expect(result).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    for (const cleanId of [
      'reordered-alternatives-only',
      'added-discriminator-tags-and-operation',
      'operation-display-changes-only',
    ]) {
      expect(corpus.cases.find((item) => item.id === cleanId)?.expected.diagnostics).toEqual([]);
    }

    // Duplicate outputs count only once per expected match.
    const duplicatedActual = [...actual, actual[0]!];
    expect(score(expected, duplicatedActual)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 0,
      precision: 0.8,
      recall: 1,
    });

    // Negative control: change one witness field and verify both the miss and extra.
    const changedLabel = [...expected];
    const targetCase = corpus.cases.find((item) => item.id === 'retargeted-explicit-mapping');
    const first = targetCase?.expected.diagnostics[0];
    expect(first).toBeDefined();
    changedLabel[changedLabel.indexOf(witnessKey(targetCase!.id, first!))] = JSON.stringify([
      'retargeted-explicit-mapping',
      'changed-request-discriminator-target',
      '/payments',
      'post',
      'kind',
      'card',
      '#/components/schemas/Card',
      '#/components/schemas/Bank',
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
