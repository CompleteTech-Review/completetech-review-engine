import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  findI18nextKeySeparatorCollisions,
  type I18nextKeySeparatorCollisionsInput,
  type I18nextKeySeparatorCollision,
} from '../src/i18next-key-separator-collisions.js';

type Case = {
  id: string;
  pullRequest: string;
  input: I18nextKeySeparatorCollisionsInput;
  expected: I18nextKeySeparatorCollision[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/translation-key-ambiguity-v1/corpus.json', import.meta.url),
);
const witnessKey = (caseId: string, item: I18nextKeySeparatorCollision) =>
  JSON.stringify([
    caseId,
    item.locale,
    item.namespace,
    item.requiredKey,
    item.sourcePaths.map((path) => [...path]),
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

describe('translation key ambiguity corpus v1', () => {
  it('matches exact independent outputs and scores case-specific path witnesses', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'custom-separator-boundary-pr',
        'default-dot-scoped-pr',
        'disabled-separator-pr',
        'unrelated-ambiguity-control-pr',
      ].sort(),
    );

    const expected: string[] = [];
    const actual: string[] = [];
    for (const item of corpus.cases) {
      const result = findI18nextKeySeparatorCollisions(item.input);
      expect(result, item.id).toEqual({
        validatorVersion: '1.0.0',
        evidenceLevel: 'static_tool',
        diagnostics: item.expected,
      });
      expected.push(...item.expected.map((witness) => witnessKey(item.id, witness)));
      actual.push(...result.diagnostics.map((witness) => witnessKey(item.id, witness)));
    }

    const result = score(expected, actual);
    console.info('Translation key ambiguity exact witness scores', result);
    expect(result).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const negativeExpected = [...expected];
    const collisionCase = corpus.cases.find((item) => item.id === 'default-dot-scoped-pr');
    expect(collisionCase?.expected[0]).toBeDefined();
    const original = collisionCase!.expected[0]!;
    negativeExpected[negativeExpected.indexOf(witnessKey(collisionCase!.id, original))] =
      witnessKey(collisionCase!.id, {
        ...original,
        sourcePaths: [['menu', 'heading'], ['menu.title']],
      });
    expect(score(negativeExpected, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
