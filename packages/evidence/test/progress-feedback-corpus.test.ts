import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyTransitionFeedback,
  type JourneyTransitionFeedbackDiagnostic,
} from '../src/journey-transition-feedback.js';

type Finding = Extract<JourneyTransitionFeedbackDiagnostic, { code: 'lost-progress-feedback' }>;
type ExpectedFinding = {
  caseId: string;
  code: 'lost-progress-feedback';
  flowId: string;
  stepId: string;
  source?: { path: string; line: number };
};
type Inconclusive = Extract<JourneyTransitionFeedbackDiagnostic, { code: 'inconclusive' }>;
type ExpectedInconclusive = Inconclusive & { caseId: string };
type Case = {
  id: string;
  description: string;
  before: Parameters<typeof compareJourneyTransitionFeedback>[0]['before'];
  after: Parameters<typeof compareJourneyTransitionFeedback>[0]['after'];
  expected: (ExpectedFinding | ExpectedInconclusive)[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/progress-feedback-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'checkout-submit-last-indicator-removed',
  'signup-submit-same-step-independent-flow',
  'spinner-replaced-by-visible-message',
  'repaired-head-preserves-visible-feedback',
  'repeat-action-change-is-separate',
  'unknown-dynamic-presentation',
  'partial-inventory',
];

function findingIdentity(item: Finding | ExpectedFinding): string {
  return JSON.stringify([
    'caseId' in item ? item.caseId : '',
    item.code,
    item.flowId,
    item.stepId,
    item.source?.path ?? null,
    item.source?.line ?? null,
  ]);
}

function score(actual: readonly ExpectedFinding[], expected: readonly ExpectedFinding[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => findingIdentity(label) === findingIdentity(observation),
    );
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

describe('JourneyWise progress feedback corpus v1', () => {
  it('replays stable synthetic cases against independently authored labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      schemaVersion: number;
      corpusId: string;
      cases: Case[];
    };
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('progress-feedback-corpus-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const actualTotal: ExpectedFinding[] = [];
    const expectedTotal: ExpectedFinding[] = [];
    let inconclusiveTotal = 0;
    for (const item of corpus.cases) {
      const result = compareJourneyTransitionFeedback({ before: item.before, after: item.after });
      const expectedInconclusive = item.expected.filter(
        (label): label is ExpectedInconclusive => label.code === 'inconclusive',
      );
      const expectedFindings = item.expected.filter(
        (label): label is ExpectedFinding => label.code === 'lost-progress-feedback',
      );
      const actualFindings = result.diagnostics
        .filter((diagnostic): diagnostic is Finding => diagnostic.code === 'lost-progress-feedback')
        .map((diagnostic) => ({ caseId: item.id, ...diagnostic }));
      const actualInconclusive = result.diagnostics.filter(
        (diagnostic): diagnostic is Inconclusive => diagnostic.code === 'inconclusive',
      );

      expect(result.status, `${item.id}: status`).toBe(
        expectedInconclusive.length ? 'inconclusive' : 'complete',
      );
      expect(actualInconclusive, `${item.id}: inconclusive evidence`).toEqual(
        expectedInconclusive.map(({ caseId: _caseId, ...label }) => label),
      );
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(
        result.diagnostics.every((diagnostic) => diagnostic.evidenceLevel === 'model_inferred'),
      ).toBe(true);
      expect(
        score(actualFindings, expectedFindings),
        `${item.id}: one-to-one labels`,
      ).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      actualTotal.push(...actualFindings);
      expectedTotal.push(...expectedFindings);
      inconclusiveTotal += actualInconclusive.length;
    }

    expect(score(actualTotal, expectedTotal)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(inconclusiveTotal).toBe(2);
  });

  it('scores a changed flow, step or source label as one extra and one miss', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find(({ id }) => id === 'checkout-submit-last-indicator-removed');
    expect(item).toBeDefined();
    const findings = compareJourneyTransitionFeedback({ before: item!.before, after: item!.after })
      .diagnostics.filter(
        (diagnostic): diagnostic is Finding => diagnostic.code === 'lost-progress-feedback',
      )
      .map((diagnostic) => ({ caseId: item!.id, ...diagnostic }));
    const changed = item!.expected.map((label) =>
      label.code === 'lost-progress-feedback'
        ? { ...label, source: { path: 'src/checkout/Submit.tsx', line: 999 } }
        : label,
    );
    expect(score(findings, changed as ExpectedFinding[])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
