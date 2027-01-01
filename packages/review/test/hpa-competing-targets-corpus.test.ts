import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findHpaCompetingTargets } from '../src/hpa-competing-targets.js';

interface Label {
  target: { namespace: string; apiVersion: string; kind: string; name: string };
  hpas: Array<{
    name: string;
    namespace: string;
    locations: Array<{ file: string; line?: number }>;
  }>;
}

interface ReplayCase {
  id: string;
  input: unknown;
  expected: Label[];
  expectedError?: string;
}

interface Corpus {
  schemaVersion: number;
  corpusId: string;
  cases: ReplayCase[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/hpa-competing-targets-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;

const canonical = (value: unknown): string => JSON.stringify(value);

const score = (expected: Label[], actual: Label[]) => {
  const expectedKeys = new Set(expected.map(canonical));
  const actualKeys = new Set(actual.map(canonical));
  const truePositives = [...expectedKeys].filter((key) => actualKeys.has(key)).length;
  const falsePositives = [...actualKeys].filter((key) => !expectedKeys.has(key)).length;
  const falseNegatives = [...expectedKeys].filter((key) => !actualKeys.has(key)).length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: actualKeys.size === 0 ? 1 : truePositives / actualKeys.size,
    recall: expectedKeys.size === 0 ? 1 : truePositives / expectedKeys.size,
  };
};

describe('HPA competing target corpus replay', () => {
  it('replays every versioned synthetic case through the real helper and matches exact labeled groups', () => {
    expect(corpus).toMatchObject({ schemaVersion: 1, corpusId: 'hpa-competing-targets-corpus-v1' });
    const expected: Label[] = [];
    const actual: Label[] = [];

    for (const testCase of corpus.cases) {
      if (testCase.expectedError) {
        expect(() => findHpaCompetingTargets(testCase.input), testCase.id).toThrow(
          new RegExp(testCase.expectedError, 'i'),
        );
        continue;
      }

      const result = findHpaCompetingTargets(testCase.input);
      expect(result.status, testCase.id).toBe(
        testCase.expected.length > 0 ? 'competing-targets' : 'clean',
      );
      expected.push(...testCase.expected);
      actual.push(...result.conflicts);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a wrong namespace or an extra group member as an extra and a miss', () => {
    const labeled: Label = {
      target: {
        namespace: 'payments',
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        name: 'checkout',
      },
      hpas: [
        {
          name: 'checkout-a',
          namespace: 'payments',
          locations: [
            { file: 'deploy/a-copy.yaml', line: 9 },
            { file: 'deploy/a.yaml', line: 5 },
          ],
        },
        {
          name: 'checkout-b',
          namespace: 'payments',
          locations: [{ file: 'deploy/b.yaml', line: 12 }],
        },
        {
          name: 'checkout-c',
          namespace: 'payments',
          locations: [{ file: 'deploy/c.yaml', line: 18 }],
        },
      ],
    };
    const wrong = structuredClone(labeled);
    wrong.target.namespace = 'billing';
    wrong.hpas.push({
      name: 'checkout-d',
      namespace: 'payments',
      locations: [{ file: 'deploy/d.yaml', line: 24 }],
    });

    expect(score([labeled], [wrong])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
