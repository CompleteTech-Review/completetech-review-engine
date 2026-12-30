import { describe, expect, it, vi } from 'vitest';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';
import {
  reviseDraftFromAuthorizedAnswer,
  type AnswerRevisionAuditRecord,
  type AnswerRevisionPermission,
  type AuthorizedAnswerRevisionInput,
} from '../src/authorized-answer-revision.js';

const command = parsePlannerCommand('/answer 1A') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;
const textCommand = parsePlannerCommand('/answer 1 please add export') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;
const repository = 'acme/widgets';
const write: AnswerRevisionPermission = {
  status: 'available', actorId: 'writer-1', repository, permission: 'write', observedAtMs: 100,
};

function history() {
  const parsed = parsePreviewText(JSON.stringify({
    schema: 'ctr.planner.preview/v1', summary: 'Initial',
    requirements: [{ key: 'REQ-01', statement: 'Search', source: 'initial', status: 'decided' }],
    items: [{ key: 'TASK-01', title: 'Search', body: '', requirements: ['REQ-01'] }],
    assumptions: [], openQuestions: [],
  }));
  const register = assembleDraftRegister({
    summary: 'Initial', statements: [{ id: 'search', statement: 'Search', source: 'initial', status: 'decided' }],
    assumptions: [], openQuestions: [],
  });
  const sealed = parsePreviewText(JSON.stringify({ ...parsed.document, requirements: register.requirements }));
  return {
    sessionKey: 'session-a', version: 1, identities: register.identities,
    versions: [{ sessionKey: 'session-a', version: 1, answerRef: null, answerFingerprint: null,
      canonicalJson: sealed.canonicalJson, hash: sealed.hash }],
  };
}

function setup(overrides: Partial<AuthorizedAnswerRevisionInput> = {}) {
  const previous = history();
  const recordAudit = overrides.recordAudit ?? vi.fn(async (_record: AnswerRevisionAuditRecord) => {});
  const readPermission = overrides.readPermission ?? vi.fn(async () => write);
  const input: AuthorizedAnswerRevisionInput = {
    issueId: 'issue-7', repository, issueAuthorId: 'author-1', actorId: 'writer-1',
    answerIssueId: 'issue-7', answerActorId: 'writer-1',
    revisionInput: {
      previous, expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-a', ref: 'answer-a', command },
      revision: { summary: 'Revised', statements: [{ id: 'search', statement: 'Search plus export', source: 'answer-a', status: 'decided' }],
        tasks: [{ key: 'TASK-02', title: 'Export', body: '', requirementIds: ['search'] }], assumptions: [], openQuestions: [] },
    }, readPermission, recordAudit, ...overrides,
  };
  return { input, previous, recordAudit, readPermission };
}

describe('reviseDraftFromAuthorizedAnswer', () => {
  it('accepts both parsed answer forms for an authorized writer without granting approval', async () => {
    const { input } = setup();
    const choices = await reviseDraftFromAuthorizedAnswer(input);
    expect(choices.status).toBe('revised');
    if (choices.status === 'revised') {
      expect(choices.revision.version).toBe(2);
      expect(choices.revision).not.toHaveProperty('approved');
    }
    const text = await reviseDraftFromAuthorizedAnswer({
      ...input, revisionInput: { ...input.revisionInput,
        answer: { ...input.revisionInput.answer, ref: 'answer-text', command: textCommand } },
    });
    expect(text.status).toBe('revised');
  });

  it('allows the verified issue author without write access', async () => {
    const { input } = setup({ actorId: 'author-1', answerActorId: 'author-1', readPermission: async () => ({ status: 'available', actorId: 'author-1', repository, permission: 'read', observedAtMs: 101 }) });
    await expect(reviseDraftFromAuthorizedAnswer(input)).resolves.toMatchObject({ status: 'revised' });
  });

  it('denies an unrelated reader, revoked access and mismatched identity bindings', async () => {
    const cases: Partial<AuthorizedAnswerRevisionInput>[] = [
      { actorId: 'reader-2', answerActorId: 'reader-2', readPermission: async () => ({ ...write, actorId: 'reader-2', permission: 'read' }) },
      { readPermission: async () => ({ status: 'available', actorId: 'writer-1', repository, permission: 'read', observedAtMs: 102 }) },
      { answerIssueId: 'issue-other' },
      { answerActorId: 'someone-else' },
      { repository: 'acme/other' },
    ];
    for (const override of cases) {
      const { input, previous, recordAudit } = setup(override);
      await expect(reviseDraftFromAuthorizedAnswer(input)).resolves.toEqual({ status: 'denied', revision: null });
      expect(input.revisionInput.previous).toEqual(previous);
      expect(recordAudit).toHaveBeenCalledOnce();
    }
  });

  it('denies unavailable or mismatched permission evidence', async () => {
    for (const permission of [
      { status: 'unavailable' } as const,
      { ...write, actorId: 'other' },
      { ...write, repository: 'acme/other' },
    ]) {
      const { input } = setup({ readPermission: async () => permission });
      await expect(reviseDraftFromAuthorizedAnswer(input)).resolves.toMatchObject({ status: 'denied', revision: null });
    }
  });

  it('does not revise if audit recording fails and omits answer text from audit', async () => {
    const { input: base } = setup();
    const { input, previous, recordAudit } = setup({
      recordAudit: vi.fn(async () => {
        throw new Error('offline');
      }),
      revisionInput: {
        ...base.revisionInput,
        answer: { sessionKey: 'session-a', ref: 'answer-text', command: textCommand },
      },
    });
    const result = await reviseDraftFromAuthorizedAnswer(input);
    expect(result).toEqual({ status: 'unavailable', revision: null });
    expect(input.revisionInput.previous).toEqual(previous);
    const audit = vi.mocked(recordAudit).mock.calls[0]![0]!;
    expect(Object.keys(audit).sort()).toEqual(['actorId', 'answerRef', 'issueId', 'outcome', 'permission', 'repository', 'sessionKey']);
    expect(JSON.stringify(audit)).not.toContain('please add export');
  });

  it('records bounded audit decisions and safely replays an accepted answer', async () => {
    const { input, recordAudit } = setup();
    const first = await reviseDraftFromAuthorizedAnswer(input);
    expect(first.status).toBe('revised');
    if (first.status !== 'revised') return;
    const replay = await reviseDraftFromAuthorizedAnswer({
      ...input, revisionInput: { ...input.revisionInput, previous: first.revision, expectedPreviousVersion: 2 },
    });
    expect(replay).toEqual(first);
    expect(recordAudit).toHaveBeenCalledTimes(2);
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'allowed', answerRef: 'answer-a' }));
  });
});
