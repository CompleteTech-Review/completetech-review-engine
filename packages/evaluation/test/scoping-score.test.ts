import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadScopingCorpus } from '../src/scoping-corpus.js';
import { scoreScopingReplay, type ScopingReplay } from '../src/scoping-score.js';

const corpus = await loadScopingCorpus(resolve('../../fixtures/evaluation/scoping-v1/corpus.json'));
const outcome = (caseId: string): ScopingReplay['cases'][number] => ({
  caseId,
  completed: true,
  rounds: 4,
  requirements: [
    { requirementId: 'r1', answerIds: ['a3'], covered: true },
    { requirementId: 'r2', answerIds: ['a4'], covered: true },
  ],
  contradictions: [{ contradictionId: 'c1', answerIds: ['a1', 'a2'], caught: true }],
});
const replay = (): ScopingReplay => ({
  fixtureVersion: 'scoping-v1',
  cases: corpus.cases.map((item) => outcome(item.id)),
});

describe('scoping replay metrics', () => {
  it('reports fully covered outcomes and a weighted aggregate', () => {
    const result = scoreScopingReplay(corpus, replay());
    expect(result.cases[0]).toMatchObject({
      status: 'complete',
      requirementCoverage: 1,
      contradictionsCaught: 1,
      roundsToCompletion: 4,
    });
    expect(result.aggregate).toMatchObject({
      status: 'complete',
      requirementCoverage: 1,
      contradictionsCaught: 1,
      meanRoundsToCompletion: 4,
      requirementsCovered: 6,
      requirementsExpected: 6,
    });
  });
  it('records missed contradictions and uncovered requirements', () => {
    const input = replay();
    input.cases[0]!.contradictions[0]!.caught = false;
    input.cases[0]!.requirements[0]!.covered = false;
    const result = scoreScopingReplay(corpus, input);
    expect(result.cases[0]).toMatchObject({
      status: 'complete',
      requirementCoverage: 0.5,
      contradictionsCaught: 0,
    });
    expect(result.aggregate).toMatchObject({
      requirementCoverage: 5 / 6,
      contradictionsCaught: 2 / 3,
    });
  });
  it('marks missing results incomplete and rates and completion rounds undefined', () => {
    const input = replay();
    input.cases[0]!.requirements.pop();
    input.cases[0]!.completed = false;
    input.cases[0]!.rounds = null;
    input.cases.pop();
    const result = scoreScopingReplay(corpus, input);
    expect(result.cases[0]).toMatchObject({
      status: 'incomplete',
      requirementCoverage: null,
      contradictionsCaught: null,
      roundsToCompletion: null,
    });
    expect(result.cases[2]).toMatchObject({ status: 'incomplete', requirementCoverage: null });
    expect(result.aggregate).toMatchObject({
      status: 'incomplete',
      requirementCoverage: null,
      contradictionsCaught: null,
      meanRoundsToCompletion: null,
    });
  });
  it('does not treat a completed interview with missing outcomes or rounds as scored', () => {
    const input = replay();
    input.cases[0]!.contradictions = [];
    input.cases[1]!.rounds = null;
    const result = scoreScopingReplay(corpus, input);
    expect(result.cases[0]).toMatchObject({ status: 'incomplete', contradictionsCaught: null });
    expect(result.cases[1]).toMatchObject({ status: 'incomplete', roundsToCompletion: null });
    expect(result.aggregate.status).toBe('incomplete');
  });
  it('uses null for an empty contradiction denominator per case and aggregate', () => {
    const cleanCorpus = { ...corpus, cases: [{ ...corpus.cases[0]!, contradictions: [] }] };
    const clean = outcome(cleanCorpus.cases[0]!.id);
    clean.contradictions = [];
    const result = scoreScopingReplay(cleanCorpus, {
      fixtureVersion: 'scoping-v1',
      cases: [clean],
    });
    expect(result.cases[0]!.contradictionsCaught).toBeNull();
    expect(result.aggregate.contradictionsCaught).toBeNull();
  });
  it('rejects mismatched versions, duplicate, unknown or ungrounded outcome records', () => {
    const changes: ((input: ScopingReplay) => void)[] = [
      (x) => {
        x.fixtureVersion = 'other';
      },
      (x) => {
        x.cases.push(x.cases[0]!);
      },
      (x) => {
        x.cases[0]!.caseId = 'unknown';
      },
      (x) => {
        x.cases[0]!.requirements.push(x.cases[0]!.requirements[0]!);
      },
      (x) => {
        x.cases[0]!.requirements[0]!.answerIds = ['a1'];
      },
      (x) => {
        x.cases[0]!.contradictions[0]!.answerIds = ['a1', 'a3'];
      },
      (x) => {
        x.cases[0]!.rounds = -1;
      },
    ];
    for (const change of changes) {
      const input = replay();
      change(input);
      expect(() => scoreScopingReplay(corpus, input)).toThrow();
    }
  });
  it('rejects sparse answer ID arrays for requirements and contradictions', () => {
    const requirement = replay();
    requirement.cases[0]!.requirements[0]!.answerIds = new Array<string>(1);
    expect(() => scoreScopingReplay(corpus, requirement)).toThrow('Invalid scoping replay');

    const contradiction = replay();
    contradiction.cases[0]!.contradictions[0]!.answerIds = new Array<string>(2);
    contradiction.cases[0]!.contradictions[0]!.answerIds[0] = 'a1';
    expect(() => scoreScopingReplay(corpus, contradiction)).toThrow('Invalid scoping replay');
  });
});
