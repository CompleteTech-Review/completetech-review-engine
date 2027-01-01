import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  JOURNEY_EVENT_ENUM_LOSS_VERSION,
  compareJourneyEventEnumLoss,
  type JourneyEventEnumDeclaration,
  type JourneyEventEnumLossDiagnostic,
  type JourneyEventEnumLossResult,
} from '../src/journey-event-enum-loss.js';

type ExpectedResult = Omit<JourneyEventEnumLossResult, 'validatorVersion'>;

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly outcome: 'determinate' | 'unknown';
  readonly before: readonly JourneyEventEnumDeclaration[];
  readonly after: readonly JourneyEventEnumDeclaration[];
  readonly expected: ExpectedResult;
}

interface Corpus {
  readonly version: number;
  readonly corpusId: string;
  readonly target: string;
  readonly evidenceLevel: 'model_inferred';
  readonly cases: readonly CorpusCase[];
}

interface ScoreSummary {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/analytics-domain-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'harmless-addition-reordering-duplicates',
  'lost-string-choice',
  'multiple-losses-similar-events',
  'primitive-type-change',
  'unknown-choice-domain',
];

const diagnosticKey = (diagnostic: JourneyEventEnumLossDiagnostic): string =>
  JSON.stringify(diagnostic);

function collectSyntheticChoices(
  declarations: readonly JourneyEventEnumDeclaration[],
): readonly string[] {
  const choices = new Set<string>();
  for (const declaration of declarations) {
    for (const property of declaration.properties) {
      if (!property.choices) continue;
      for (const choice of property.choices) {
        if (choice.length > 0) choices.add(choice);
      }
    }
  }
  return [...choices];
}

function scoreDiagnostics(expected: readonly string[], actual: readonly string[]): ScoreSummary {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(observation);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

function assertExactDeterminateScore(
  expected: readonly string[],
  actual: readonly string[],
): ScoreSummary {
  const metrics = scoreDiagnostics(expected, actual);
  if (metrics.misses > 0) {
    throw new Error(`Determinate evaluation missed ${metrics.misses} expected positive(s)`);
  }
  if (metrics.falsePositives > 0) {
    throw new Error(
      `Determinate evaluation produced ${metrics.falsePositives} spurious diagnostic(s)`,
    );
  }
  return metrics;
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.corpusId).toBe('analytics-domain-corpus-v1');
  expect(corpus.target).toBe('compareJourneyEventEnumLoss');
  expect(corpus.evidenceLevel).toBe('model_inferred');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('JourneyWise analytics domain corpus v1', () => {
  it('replays retained event fixtures, checks exact results and redaction, and scores determinate vs unknown cases', () => {
    const corpus = loadCorpus();
    const expectedDeterminate: string[] = [];
    const actualDeterminate: string[] = [];
    const unknownCases: string[] = [];

    for (const item of corpus.cases) {
      const result = compareJourneyEventEnumLoss(item.before, item.after);
      expect(result.validatorVersion, item.id).toBe(JOURNEY_EVENT_ENUM_LOSS_VERSION);
      expect(result, item.id).toEqual({
        validatorVersion: JOURNEY_EVENT_ENUM_LOSS_VERSION,
        ...item.expected,
      });
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      for (const diagnostic of result.diagnostics) {
        expect(diagnostic.evidenceLevel, `${item.id}: ${diagnostic.code}`).toBe('model_inferred');
      }

      const serialized = JSON.stringify(result);
      for (const choice of collectSyntheticChoices([...item.before, ...item.after])) {
        expect(serialized, `${item.id}: choice string leaked`).not.toContain(choice);
      }

      if (item.outcome === 'unknown') {
        unknownCases.push(item.id);
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.diagnostics, item.id).toEqual([
          { code: 'inconclusive', evidenceLevel: 'model_inferred' },
        ]);
        continue;
      }

      expect(result.status, item.id).toBe('complete');
      expectedDeterminate.push(...item.expected.diagnostics.map(diagnosticKey));
      actualDeterminate.push(...result.diagnostics.map(diagnosticKey));
    }

    const metrics = assertExactDeterminateScore(expectedDeterminate, actualDeterminate);
    console.info('analytics-domain-corpus-v1 determinate scores', {
      ...metrics,
      unknownCases,
      unknownCount: unknownCases.length,
    });
    expect(metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual(['unknown-choice-domain']);
  });

  it('fails the evaluation check when a positive is missed or a spurious diagnostic appears', () => {
    const corpus = loadCorpus();
    const expectedDeterminate = corpus.cases
      .filter((item) => item.outcome === 'determinate')
      .flatMap((item) => item.expected.diagnostics.map(diagnosticKey));

    const missedPositive = expectedDeterminate.slice(1);
    expect(scoreDiagnostics(expectedDeterminate, missedPositive)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 0.75,
    });
    expect(() => assertExactDeterminateScore(expectedDeterminate, missedPositive)).toThrow(
      /missed 1 expected positive/,
    );

    const spuriousDiagnostic: JourneyEventEnumLossDiagnostic = {
      code: 'removed-string-choices',
      event: 'onboarding_step_viewed',
      property: 'plan_tier',
      removedChoiceCount: 1,
      evidenceLevel: 'model_inferred',
    };
    const withSpurious = [...expectedDeterminate, diagnosticKey(spuriousDiagnostic)];
    expect(scoreDiagnostics(expectedDeterminate, withSpurious)).toEqual({
      truePositives: 4,
      falsePositives: 1,
      misses: 0,
      precision: 0.8,
      recall: 1,
    });
    expect(() => assertExactDeterminateScore(expectedDeterminate, withSpurious)).toThrow(
      /produced 1 spurious diagnostic/,
    );
  });
});
