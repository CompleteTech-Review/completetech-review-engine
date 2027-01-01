import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { assert, describe, expect, it } from 'vitest';
import {
  JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION,
  detectJourneySuccessWithoutFeedback,
  type JourneySuccessFlow,
  type JourneySuccessWithoutFeedbackFinding,
  type JourneySuccessWithoutFeedbackInput,
} from '../src/journey-success-without-feedback.js';

type CorpusCase = JourneySuccessWithoutFeedbackInput & {
  id: string;
  expected: JourneySuccessWithoutFeedbackFinding[];
};
type Label = JourneySuccessWithoutFeedbackFinding & { caseId: string };

const corpusUrl = new URL(
  '../../../fixtures/evaluation/submission-feedback-paths-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusUrl, 'utf8')) as {
  version: number;
  checkerVersion: string;
  cases: CorpusCase[];
};

function reverseFlow(flow: JourneySuccessFlow): JourneySuccessFlow {
  return {
    ...flow,
    nodes: flow.nodes.toReversed(),
    edges: flow.edges.toReversed(),
    feedback: flow.feedback.toReversed(),
    successfulDestinations: flow.successfulDestinations.toReversed(),
  };
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('JourneyWise submission feedback paths corpus v1', () => {
  it('pins the checker and both seeded and clean cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.checkerVersion).toBe(JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'acknowledged-shortcut',
      'branch-notices',
      'shared-success-shortcut',
      'tied-shortcuts',
    ]);
  });

  it.each(corpus.cases)('replays $id in both input orders', ({ baseline, current, expected }) => {
    const result = detectJourneySuccessWithoutFeedback({ baseline, current });
    expect(result).toEqual({
      validatorVersion: corpus.checkerVersion,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      findings: expected,
      diagnostics: [],
    });
    expect(
      detectJourneySuccessWithoutFeedback({
        baseline: reverseFlow(baseline),
        current: reverseFlow(current),
      }),
    ).toEqual(result);

    for (const { actionId, submission, path } of result.findings) {
      const edge = current.edges.find(
        (item) =>
          item.kind === 'submission' &&
          item.actionId === actionId &&
          isDeepStrictEqual(item.source, submission),
      );
      assert(edge, 'The witness must identify a current submission');
      expect(path[0]).toBe(edge.to);
      expect(baseline.edges).toContainEqual(
        expect.objectContaining({ kind: 'submission', actionId, from: edge.from, to: edge.to }),
      );
      for (const [i, to] of path.slice(1).entries()) {
        expect(current.edges).toContainEqual(expect.objectContaining({ from: path[i], to }));
      }
      expect(current.successfulDestinations).toContain(path.at(-1));
      const acknowledgements = current.feedback.filter(
        (marker) => marker.actionId === actionId && path.includes(marker.nodeId),
      );
      expect(acknowledgements).toEqual([]);
    }
  });

  it('matches each label once and counts each substitution as one miss and one extra', () => {
    const expected = corpus.cases.flatMap(({ id, expected: labels }) =>
      labels.map((label) => ({ ...label, caseId: id })),
    );
    const actual = corpus.cases.flatMap(({ id, baseline, current }) =>
      detectJourneySuccessWithoutFeedback({ baseline, current }).findings.map((finding) => ({
        ...finding,
        caseId: id,
      })),
    );
    expect(score(actual, expected)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // The other tied route reaches the same screen from the same submission.
    const wrongPath = expected.map((label) =>
      label.caseId === 'tied-shortcuts' ? { ...label, path: ['pending', 'outbox', 'sent'] } : label,
    );
    // Line 12 identifies the baseline submission, which moved in the current revision.
    const wrongSource = expected.map((label) =>
      label.caseId === 'shared-success-shortcut'
        ? { ...label, submission: { ...label.submission, line: 12 } }
        : label,
    );
    for (const substituted of [wrongPath, wrongSource]) {
      expect(score(actual, substituted)).toEqual({
        truePositives: 1,
        falsePositives: 1,
        misses: 1,
        precision: 0.5,
        recall: 0.5,
      });
    }

    expect(score([...actual, actual[0]!], expected)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
