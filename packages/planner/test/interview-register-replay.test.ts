import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';

interface CorpusAnswer {
  id: string;
  question: string;
  answer: string;
}

interface CorpusRequirement {
  id: string;
  text: string;
  status: 'decided' | 'proposed';
  answerIds: string[];
}

interface CorpusCase {
  id: string;
  project: string;
  answers: CorpusAnswer[];
  requirements: CorpusRequirement[];
  contradictions: {
    id: string;
    answerIds: string[];
    resolution: string;
    resolutionAnswerId: string;
  }[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/scoping-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: string; cases: CorpusCase[] };

// This explicit test mapping is the expected planner input, independent of any model output.
const expectedByProject: Record<string, { id: string; statement: string; answerIds: string[] }[]> =
  {
    'browser-portal': [
      {
        id: 'r1',
        statement: 'Use a shared state library for schedule state across screens.',
        answerIds: ['a3'],
      },
      {
        id: 'r2',
        statement: 'Render the signed-in application in the browser.',
        answerIds: ['a4'],
      },
    ],
    'partner-api': [
      {
        id: 'r1',
        statement: 'Use idempotency keys for retryable inventory changes.',
        answerIds: ['a3'],
      },
      {
        id: 'r2',
        statement: 'Publish API schemas and version breaking changes.',
        answerIds: ['a4'],
      },
    ],
    'records-service': [
      { id: 'r1', statement: 'Retain account data for 90 days after closure.', answerIds: ['a3'] },
      {
        id: 'r2',
        statement: 'Map deletion requests to each data store and track completion.',
        answerIds: ['a4'],
      },
    ],
  };

const sourceFor = (answerIds: readonly string[]) =>
  answerIds.map((id) => `answer:${id}`).join(', ');

describe('scoping corpus to draft register replay', () => {
  it('maps each fictional project to exact decided requirements and answer origins', () => {
    expect(corpus.version).toBe('scoping-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(Object.keys(expectedByProject).sort());

    for (const project of corpus.cases) {
      const expected = expectedByProject[project.id]!;
      const answerIds = new Set(project.answers.map(({ id }) => id));
      expect(
        project.requirements.map(({ id, text, status, answerIds: sources }) => ({
          id,
          statement: text,
          status,
          answerIds: sources,
        })),
      ).toEqual(expected.map((item) => ({ ...item, status: 'decided' })));

      const draft = assembleDraftRegister({
        summary: project.project,
        statements: expected.map((item) => ({
          id: item.id,
          statement: item.statement,
          source: sourceFor(item.answerIds),
          status: 'decided' as const,
        })),
        assumptions: [],
        openQuestions: [],
      });
      expect(draft.requirements).toEqual(
        expected.map((item, index) => ({
          key: `REQ-0${index + 1}`,
          statement: item.statement,
          source: sourceFor(item.answerIds),
          status: 'decided',
        })),
      );
      for (const item of expected) {
        expect(item.answerIds.length).toBeGreaterThan(0);
        for (const id of item.answerIds) expect(answerIds.has(id)).toBe(true);
      }

      const contradiction = project.contradictions[0]!;
      expect(contradiction.answerIds.every((id) => answerIds.has(id))).toBe(true);
      expect(answerIds.has(contradiction.resolutionAnswerId)).toBe(true);
      expect(
        project.answers.findIndex(({ id }) => id === contradiction.resolutionAnswerId),
      ).toBeGreaterThan(
        Math.max(
          ...contradiction.answerIds.map((id) => project.answers.findIndex((a) => a.id === id)),
        ),
      );

      const revised = assembleDraftRegister({
        summary: project.project,
        statements: [
          {
            id: 'r2',
            statement: expected[1]!.statement,
            source: sourceFor(expected[1]!.answerIds),
            status: 'decided',
          },
          {
            id: 'new-requirement',
            statement: 'Record an audit trail for changes to this fictional project.',
            source: sourceFor([contradiction.resolutionAnswerId]),
            status: 'proposed',
          },
        ],
        assumptions: [],
        openQuestions: [],
        priorIdentities: draft.identities,
      });
      expect(revised.requirements).toEqual([
        {
          key: 'REQ-02',
          statement: expected[1]!.statement,
          source: sourceFor(expected[1]!.answerIds),
          status: 'decided',
        },
        {
          key: 'REQ-03',
          statement: 'Record an audit trail for changes to this fictional project.',
          source: sourceFor([contradiction.resolutionAnswerId]),
          status: 'proposed',
        },
      ]);
      expect(revised.identities).toEqual([
        { id: 'r1', key: 'REQ-01' },
        { id: 'r2', key: 'REQ-02' },
        { id: 'new-requirement', key: 'REQ-03' },
      ]);
    }
  });

  it('keeps a fictional multi-answer requirement traceable through a later contradiction resolution', () => {
    const answers = [
      { id: 'memory-a1', answer: 'Allow a retry to create a duplicate action.' },
      { id: 'memory-a2', answer: 'Retries must use an idempotency key.' },
      { id: 'memory-a3', answer: 'Resolve the conflict: use idempotency keys for retries.' },
      { id: 'memory-a4', answer: 'Expose a retry outcome to the caller.' },
    ];
    const contradiction = { conflicts: ['memory-a1', 'memory-a2'], resolvedBy: 'memory-a3' };
    const expected = {
      id: 'retry-contract',
      statement: 'Use idempotency keys and return the retry outcome to the caller.',
      answerIds: ['memory-a3', 'memory-a4'],
      status: 'decided' as const,
    };
    const draft = assembleDraftRegister({
      summary: 'Fictional retry service',
      statements: [
        {
          id: expected.id,
          statement: expected.statement,
          source: sourceFor(expected.answerIds),
          status: expected.status,
        },
      ],
      assumptions: [],
      openQuestions: [],
    });

    expect(answers.findIndex(({ id }) => id === contradiction.resolvedBy)).toBeGreaterThan(
      Math.max(
        ...contradiction.conflicts.map((id) => answers.findIndex((answer) => answer.id === id)),
      ),
    );
    expect(draft.requirements).toEqual([
      {
        key: 'REQ-01',
        statement: expected.statement,
        source: 'answer:memory-a3, answer:memory-a4',
        status: 'decided',
      },
    ]);
  });
});
