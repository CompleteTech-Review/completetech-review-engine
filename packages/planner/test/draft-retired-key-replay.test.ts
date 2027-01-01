import { describe, expect, it } from 'vitest';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { reviseDraftFromAnswer } from '../src/answer-draft-revision.js';

const answer = parsePlannerCommand('/answer 1A') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;

function revision(
  statements: readonly Readonly<{
    id: string;
    statement: string;
    source: string;
    status: 'decided' | 'proposed';
  }>[],
  taskId: string,
) {
  return {
    summary: `Scope ${taskId}`,
    statements,
    tasks: [
      {
        key: `TASK-${({ A: '02', B: '03', C: '04', rejected: '05' } as Record<string, string>)[taskId]}`,
        title: `Task ${taskId}`,
        body: '',
        requirementIds: statements.map(({ id }) => id),
      },
    ],
    assumptions: [`Assumption ${taskId}`],
    openQuestions: [`Question ${taskId}`],
  };
}

describe('retired draft requirement keys across answer replay', () => {
  it('keeps history beyond the preview limit while each current register stays small', () => {
    const firstPreview = parsePreviewText(
      JSON.stringify({
        schema: 'ctr.planner.preview/v1',
        summary: 'First scope',
        requirements: [
          { key: 'REQ-01', statement: 'Search', source: 'interview', status: 'decided' },
          { key: 'REQ-02', statement: 'Filters', source: 'interview', status: 'proposed' },
        ],
        items: [{ key: 'TASK-01', title: 'Initial task', body: '', requirements: ['REQ-01'] }],
        assumptions: ['Assumption first'],
        openQuestions: ['Question first'],
      }),
    );
    const firstRegister = assembleDraftRegister({
      summary: firstPreview.document.summary,
      statements: [
        { id: 'search', statement: 'Search', source: 'interview', status: 'decided' },
        { id: 'filters', statement: 'Filters', source: 'interview', status: 'proposed' },
      ],
      assumptions: firstPreview.document.assumptions,
      openQuestions: firstPreview.document.openQuestions,
    });
    const sealedFirst = parsePreviewText(
      JSON.stringify({ ...firstPreview.document, requirements: firstRegister.requirements }),
    );
    const initialHistory = {
      sessionKey: 'session-replay',
      version: 1,
      identities: firstRegister.identities,
      versions: [
        {
          sessionKey: 'session-replay',
          version: 1,
          answerRef: null,
          answerFingerprint: null,
          canonicalJson: sealedFirst.canonicalJson,
          hash: sealedFirst.hash,
        },
      ],
    };

    const retiredA = Array.from({ length: 48 }, (_, i) => ({
      id: `a-${i + 1}`,
      statement: `A requirement ${i + 1}`,
      source: 'answer-a',
      status: 'proposed' as const,
    }));
    const answerA = { sessionKey: 'session-replay', ref: 'answer-a', command: answer };
    const revisionA = revision(retiredA, 'A');
    const afterA = reviseDraftFromAnswer({
      previous: initialHistory,
      expectedPreviousVersion: 1,
      answer: answerA,
      revision: revisionA,
    });
    expect(afterA.current.document.requirements.map(({ key }) => key)).toEqual(
      Array.from({ length: 48 }, (_, i) => `REQ-${String(i + 3).padStart(2, '0')}`),
    );

    const retiredB = Array.from({ length: 48 }, (_, i) => ({
      id: `b-${i + 1}`,
      statement: `B requirement ${i + 1}`,
      source: 'answer-b',
      status: 'decided' as const,
    }));
    const afterB = reviseDraftFromAnswer({
      previous: afterA,
      expectedPreviousVersion: 2,
      answer: { sessionKey: 'session-replay', ref: 'answer-b', command: answer },
      revision: revision(retiredB, 'B'),
    });
    expect(afterB.current.document.requirements.map(({ key }) => key)).toEqual(
      Array.from({ length: 48 }, (_, i) => `REQ-${String(i + 51).padStart(2, '0')}`),
    );

    const restored = reviseDraftFromAnswer({
      previous: afterB,
      expectedPreviousVersion: 3,
      answer: { sessionKey: 'session-replay', ref: 'answer-c', command: answer },
      revision: revision(
        [
          { id: 'search', statement: 'Search restored', source: 'answer-c', status: 'proposed' },
          { id: 'new-99', statement: 'Fresh 99', source: 'answer-c', status: 'decided' },
          { id: 'new-100', statement: 'Fresh 100', source: 'answer-c', status: 'proposed' },
          { id: 'new-101', statement: 'Fresh 101', source: 'answer-c', status: 'decided' },
        ],
        'C',
      ),
    });
    expect(restored.current.document.requirements).toEqual([
      { key: 'REQ-01', statement: 'Search restored', source: 'answer-c', status: 'proposed' },
      { key: 'REQ-99', statement: 'Fresh 99', source: 'answer-c', status: 'decided' },
      { key: 'REQ-100', statement: 'Fresh 100', source: 'answer-c', status: 'proposed' },
      { key: 'REQ-101', statement: 'Fresh 101', source: 'answer-c', status: 'decided' },
    ]);
    expect(restored.identities).toContainEqual({ id: 'filters', key: 'REQ-02' });
    expect(restored.identities).toContainEqual({ id: 'new-100', key: 'REQ-100' });
    expect(restored.current.document.items[0]?.requirements).toEqual([
      'REQ-01',
      'REQ-99',
      'REQ-100',
      'REQ-101',
    ]);

    const retiredOnlyRevision = revision(
      [
        {
          id: 'still-current',
          statement: 'Current requirement',
          source: 'answer-rejected',
          status: 'decided',
        },
      ],
      'rejected',
    );
    const taskToRetiredRequirement = {
      ...retiredOnlyRevision,
      tasks: [{ key: 'TASK-05', title: 'Retired task', body: '', requirementIds: ['a-1'] }],
    };
    expect(() =>
      reviseDraftFromAnswer({
        previous: restored,
        expectedPreviousVersion: 4,
        answer: { sessionKey: 'session-replay', ref: 'answer-rejected', command: answer },
        revision: taskToRetiredRequirement,
      }),
    ).toThrow();
    expect(restored.version).toBe(4);
    expect(restored.versions).toHaveLength(4);

    const replayedOlderAnswer = reviseDraftFromAnswer({
      previous: restored,
      expectedPreviousVersion: 4,
      answer: answerA,
      revision: revisionA,
    });
    expect(replayedOlderAnswer.version).toBe(4);
    expect(replayedOlderAnswer.versions).toEqual(restored.versions);
    expect(replayedOlderAnswer.current).toEqual(restored.current);
    expect(replayedOlderAnswer.identities).toEqual(restored.identities);

    for (const [index, version] of restored.versions.entries()) {
      const reparsed = parsePreviewText(version.canonicalJson);
      expect(reparsed.hash).toBe(version.hash);
      const label = ['first', 'A', 'B', 'C'][index];
      expect(reparsed.document.assumptions).toEqual([`Assumption ${label}`]);
      expect(reparsed.document.openQuestions).toEqual([`Question ${label}`]);
      if (index === 3)
        expect(reparsed.document.requirements[0]).toEqual({
          key: 'REQ-01',
          statement: 'Search restored',
          source: 'answer-c',
          status: 'proposed',
        });
    }
    expect(restored.identities).toHaveLength(101);
    expect(
      restored.versions.every(
        (version) => parsePreviewText(version.canonicalJson).document.requirements.length <= 100,
      ),
    ).toBe(true);
  });
});
