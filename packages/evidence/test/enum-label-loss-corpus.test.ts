import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationEnumLabels,
  type EnumDefinition,
  type MigrationEnumDiagnostic,
  type MigrationSource,
} from '../src/migration-enum-label-loss.js';

interface Revision {
  id: string;
  complete: boolean;
  enums: EnumDefinition[];
}
type ExpectedDiagnostic = MigrationEnumDiagnostic;
interface Transition {
  id: string;
  before: string;
  after: string;
  sources: MigrationSource[];
  expected: ExpectedDiagnostic[];
  unavailable: string[];
}
interface Corpus {
  version: number;
  revisions: Revision[];
  transitions: Transition[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/enum-label-loss-corpus-v1/corpus.json', import.meta.url),
);
const requiredTransitionIds = [
  'v1-to-v2-losses-and-clean-changes',
  'v2-to-v3-repaired-final-revision',
  'incomplete-inventory-is-unavailable',
];

function sameDiagnostic(left: MigrationEnumDiagnostic, right: MigrationEnumDiagnostic): boolean {
  return (
    left.code === right.code &&
    left.enum.schema === right.enum.schema &&
    left.enum.type === right.enum.type &&
    left.label === right.label &&
    JSON.stringify(left.sources) === JSON.stringify(right.sources)
  );
}

function score(
  expected: readonly MigrationEnumDiagnostic[],
  actual: readonly MigrationEnumDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(label, observation));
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.transitions.map(({ id }) => id).sort()).toEqual([...requiredTransitionIds].sort());
  expect(new Set(corpus.transitions.map(({ id }) => id)).size).toBe(corpus.transitions.length);
  return corpus;
}

function inputFor(corpus: Corpus, transition: Transition) {
  const before = corpus.revisions.find(({ id }) => id === transition.before)!;
  const after = corpus.revisions.find(({ id }) => id === transition.after)!;
  return {
    before: { complete: before.complete, enums: before.enums },
    after: { complete: after.complete, enums: after.enums },
    sources: transition.sources,
  };
}

describe('DataGuard enum label loss corpus v1', () => {
  it('matches exact diagnostic identities one to one and keeps unavailable inventory separate', () => {
    const corpus = loadCorpus();
    const expected: MigrationEnumDiagnostic[] = [];
    const actual: MigrationEnumDiagnostic[] = [];
    const unavailable: string[] = [];

    for (const transition of corpus.transitions) {
      const input = inputFor(corpus, transition);
      if (transition.unavailable.length) {
        expect(transition.expected, transition.id).toEqual([]);
        expect(() => compareMigrationEnumLabels(input), transition.id).toThrow(
          'incomplete inventory',
        );
        unavailable.push(...transition.unavailable);
        continue;
      }

      const observations = compareMigrationEnumLabels(input).diagnostics;
      const caseScore = score(transition.expected, observations);
      expect(caseScore.falsePositives, `${transition.id}: unexpected diagnostics`).toBe(0);
      expect(caseScore.misses, `${transition.id}: missing diagnostics`).toBe(0);
      expected.push(...transition.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('supported enum label losses', measured);
    console.info('unavailable inventory cases', unavailable.length);
    expect(measured).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toEqual(['after-inventory-incomplete']);
  });

  it('keeps a genuine miss when an unrelated label is also observed', () => {
    const corpus = loadCorpus();
    const transition = corpus.transitions[0]!;
    const expected = transition.expected;
    const actual = compareMigrationEnumLabels(inputFor(corpus, transition)).diagnostics;
    const wrongAndUnrelated = [
      { ...actual[0]!, label: 'New' },
      actual[1]!,
      {
        ...expected[1]!,
        enum: { schema: 'warehouse', type: 'payment_state' },
        label: 'unrelated',
      },
    ];
    expect(score(expected, wrongAndUnrelated)).toEqual({
      truePositives: 1,
      falsePositives: 2,
      misses: 1,
      precision: 1 / 3,
      recall: 1 / 2,
    });
  });
});
