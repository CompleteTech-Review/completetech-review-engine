import { describe, expect, it } from 'vitest';
import { isLiveWritePermission, parsePlannerCommand, parsePreviewText } from '../src/contract.js';
import { reviseDraftFromAnswer } from '../src/answer-draft-revision.js';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { decidePlannerApproval } from '../src/planner-approval-decision.js';
import type { ReceiptBinding } from '../src/partial-write-receipt.js';

const repository = 'acme/widgets';
const session = 'shared-session';
const writerId = 'writer-7';
const authorId = 'author-2';
const permission = (actorId: string, repositoryName: string, level: string) => ({
  status: 'available' as const,
  actorId,
  repository: repositoryName,
  permission: level,
  observedAtMs: 1000,
});

function initialDraft() {
  const register = assembleDraftRegister({
    summary: 'Search',
    statements: [
      { id: 'search', statement: 'Search records', source: 'interview', status: 'decided' },
    ],
    assumptions: [],
    openQuestions: [],
  });
  const parsed = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: register.summary,
      requirements: register.requirements,
      items: [{ key: 'TASK-01', title: 'Search', body: '', requirements: ['REQ-01'] }],
      assumptions: [],
      openQuestions: [],
    }),
  );
  return {
    sessionKey: session,
    version: 1,
    identities: register.identities,
    versions: [
      {
        sessionKey: session,
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: parsed.canonicalJson,
        hash: parsed.hash,
      },
    ],
  };
}

function binding(repositoryName: string, version: number, digest: string): ReceiptBinding {
  return { repository: repositoryName, session, version, digest };
}

function approvalCommand(version: number, digest: string) {
  return parsePlannerCommand(`/approve-plan ${version} ${digest}`);
}

describe('approval revision replay', () => {
  it('binds approval to the exact current repository, session, version, and digest', async () => {
    const writesEnabled = false;
    const first = initialDraft();
    const approvedBinding = binding(repository, first.version, first.versions[0]!.hash);
    const requestedCommand = approvalCommand(approvedBinding.version, approvedBinding.digest);
    expect(requestedCommand.kind).toBe('approve_preview');
    const requestedAudit: ReceiptBinding[] = [];
    requestedAudit.push(approvedBinding);

    const answerCommand = parsePlannerCommand('/answer 1 add export');
    expect(answerCommand.kind).toBe('answer_text');
    const issueAuthorMayAnswer = (actorId: string, isIssueAuthor: boolean, level: string) =>
      isIssueAuthor || isLiveWritePermission(level);
    expect(issueAuthorMayAnswer(authorId, true, 'read')).toBe(true);
    expect(isLiveWritePermission('read')).toBe(false);

    const revised = reviseDraftFromAnswer({
      previous: first,
      expectedPreviousVersion: first.version,
      answer: {
        sessionKey: session,
        ref: 'answer-1',
        command: answerCommand as Extract<typeof answerCommand, { kind: 'answer_text' }>,
      },
      revision: {
        summary: 'Search and export',
        statements: [
          { id: 'search', statement: 'Search records', source: 'answer-1', status: 'decided' },
          { id: 'export', statement: 'Export results', source: 'answer-1', status: 'proposed' },
        ],
        tasks: [{ key: 'TASK-02', title: 'Export results', body: '', requirementIds: ['export'] }],
        assumptions: [],
        openQuestions: [],
      },
    });
    expect(revised.version).toBe(2);
    const currentBinding = binding(repository, revised.version, revised.versions[1]!.hash);
    const audit: unknown[] = [];
    const plannerWrites: boolean = writesEnabled;
    const decide = async (
      requested: ReceiptBinding,
      current: ReceiptBinding,
      actorId = writerId,
      level = 'write',
      recordAudit: (record: unknown) => Promise<void> = async (record) => {
        audit.push(record);
      },
    ) => {
      const command = approvalCommand(requested.version, requested.digest);
      if (command.kind !== 'approve_preview') throw new Error('approval command not parsed');
      const decision = await decidePlannerApproval({
        actorId,
        requestedBinding: requested,
        currentBinding: current,
        permission: permission(actorId, requested.repository, level),
        recordAudit: recordAudit as never,
      });
      return decision;
    };

    await expect(decide(approvedBinding, currentBinding)).resolves.toEqual({
      status: 'denied',
      approval: null,
    });
    await expect(
      decide(binding(repository, currentBinding.version, approvedBinding.digest), currentBinding),
    ).resolves.toEqual({ status: 'denied', approval: null });
    expect(audit).toHaveLength(2);
    expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ outcome: 'denied' })]));

    await expect(
      decide(
        binding(repository, currentBinding.version, currentBinding.digest),
        currentBinding,
        authorId,
        'read',
      ),
    ).resolves.toEqual({ status: 'denied', approval: null });
    await expect(
      decide(
        binding(repository, currentBinding.version, currentBinding.digest),
        currentBinding,
        writerId,
        'write',
        async () => {
          throw new Error('audit unavailable');
        },
      ),
    ).resolves.toEqual({ status: 'unavailable', approval: null });
    expect(plannerWrites).toBe(false);

    const collidingRepositoryBinding = binding(
      'other/widgets',
      currentBinding.version,
      currentBinding.digest,
    );
    await expect(decide(collidingRepositoryBinding, currentBinding)).resolves.toEqual({
      status: 'denied',
      approval: null,
    });
    await expect(decide(currentBinding, currentBinding)).resolves.toEqual({
      status: 'approved',
      actorId: writerId,
      binding: currentBinding,
    });
    expect(plannerWrites).toBe(false);
    expect(audit).toHaveLength(5);
    expect(audit.at(-1)).toMatchObject({ binding: currentBinding, outcome: 'approved' });
    expect(requestedAudit).toEqual([approvedBinding]);
  });
});
