import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessDataGuardMigrationOutcomes } from '../src/dataguard-migration-outcomes.js';

type Level = 'model_inferred' | 'static_tool' | 'test_reproduced' | 'runtime_verified';
type Case = {
  id: string;
  complete: boolean;
  findings: string[];
  migrations: Array<{
    migrationId: string;
    steps: Array<{
      stepKey: string;
      name: string;
      outcome: 'reproduced-failure' | 'passed' | 'setup-failed' | 'skipped' | 'inconclusive';
      findingIds: string[];
      evidenceRef: string;
    }>;
  }>;
  expected: {
    evidenceLevels: Record<string, Level>;
    cards: Record<string, string>;
    promotedFindings: string[];
  };
};
type Score = {
  truePositives: number;
  falsePositives: number;
  misses: number;
  precision: number;
  recall: number;
};

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const path = new URL(
  '../../../fixtures/evaluation/migration-step-cohort-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: Case[] };
const requiredCases = [
  'same-step-names-across-migrations',
  'one-step-supports-several-findings',
  'several-steps-support-one-finding',
  'setup-failure-does-not-reproduce',
  'clean-run',
  'incomplete-run',
  'paired-roster-alpha',
  'paired-roster-beta',
];

function score(expected: string[], actual: string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const identity of actual) {
    const index = remaining.indexOf(identity);
    if (index < 0) falsePositives++;
    else {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 1,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
  };
}

function evaluate(entries: Case[], requireFullCorpus = true, validateLabels = true) {
  const ids = entries.map(({ id }) => id);
  if (
    new Set(ids).size !== ids.length ||
    (requireFullCorpus && requiredCases.some((id) => !ids.includes(id)))
  ) {
    throw new Error('Missing or duplicate corpus case');
  }
  const expected: string[] = [];
  const actual: string[] = [];
  for (const entry of entries) {
    if (validateLabels) {
      expect(Object.keys(entry.expected.evidenceLevels).sort()).toEqual([...entry.findings].sort());
      expect(Object.keys(entry.expected.cards).sort()).toEqual([...entry.findings].sort());
      expect([...entry.expected.promotedFindings].sort()).toEqual(
        Object.entries(entry.expected.evidenceLevels)
          .filter(([, level]) => level === 'test_reproduced')
          .map(([findingId]) => findingId)
          .sort(),
      );
    }
    for (const findingId of entry.findings) {
      const result = assessDataGuardMigrationOutcomes({
        scope,
        finding: { id: findingId, headSha: scope.headSha, evidenceLevel: 'static_tool' },
        complete: entry.complete,
        migrations: entry.migrations.map((migration) => ({ ...scope, ...migration })),
      });
      if (validateLabels) {
        expect(result.evidenceLevel, `${entry.id}/${findingId} evidence level`).toBe(
          entry.expected.evidenceLevels[findingId],
        );
        expect(result.card, `${entry.id}/${findingId} availability wording`).toBe(
          entry.expected.cards[findingId],
        );
      }
      expect(result.summary).toBe(result.card);
      const identity = `${entry.id}/${findingId}`;
      if (entry.expected.promotedFindings.includes(findingId)) expected.push(identity);
      if (result.evidenceLevel === 'test_reproduced') actual.push(identity);
    }
  }
  return score(expected, actual);
}

describe('DataGuard migration step cohort synthetic corpus v1', () => {
  it('scores each case and finding once against hand-labelled evidence levels', () => {
    expect(corpus.version).toBe(1);
    expect(evaluate(corpus.cases)).toEqual({
      truePositives: 10,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('holds total failure counts constant while changing independently linked finding roster', () => {
    const [alpha, beta] = corpus.cases.slice(-2)!;
    const failureCount = (entry: Case) =>
      entry.migrations
        .flatMap(({ steps }) => steps)
        .filter(({ outcome }) => outcome === 'reproduced-failure').length;
    expect(failureCount(alpha!)).toBe(2);
    expect(failureCount(beta!)).toBe(2);
    expect(alpha!.expected.promotedFindings).toEqual(['paired-a', 'paired-b']);
    expect(beta!.expected.promotedFindings).toEqual(['paired-a', 'paired-c']);
    expect(evaluate([alpha!, beta!], false)).toMatchObject({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
    });
  });

  it('counts a finding once when multiple steps corroborate it and rejects altered labels', () => {
    const multiStep = corpus.cases.find(({ id }) => id === 'several-steps-support-one-finding')!;
    expect(multiStep.expected.promotedFindings).toEqual(['cascade-delete']);
    const altered = structuredClone(corpus.cases);
    const alteredCase = altered.find(({ id }) => id === multiStep.id)!;
    alteredCase.expected.promotedFindings = ['unrelated-index'];
    expect(evaluate(altered, false, false)).toMatchObject({ falsePositives: 1, misses: 1 });
  });
});
