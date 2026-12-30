import { describe, expect, it } from 'vitest';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { reviseDraftFromAnswer } from '../src/answer-draft-revision.js';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';
import {
  decidePlannerApproval,
  type PlannerApprovalAuditRecord,
} from '../src/planner-approval-decision.js';
import type { ReceiptBinding } from '../src/partial-write-receipt.js';

const firstCommand = parsePlannerCommand('/answer 1A') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;
const secondCommand = parsePlannerCommand('/answer 2 include a history view') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;

function initialHistory() {
  const parsed = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: 'Fictional inventory planning',
      requirements: [
        { key: 'REQ-01', statement: 'Track items', source: 'initial interview', status: 'decided' },
      ],
      items: [{ key: 'TASK-01', title: 'Track items', body: '', requirements: ['REQ-01'] }],
      assumptions: [],
      openQuestions: [],
    }),
  );
  const register = assembleDraftRegister({
    summary: parsed.document.summary,
    statements: [
      {
        id: 'track-items',
        statement: 'Track items',
        source: 'initial interview',
        status: 'decided',
      },
    ],
    assumptions: [],
    openQuestions: [],
  });
  const sealed = parsePreviewText(
    JSON.stringify({ ...parsed.document, requirements: register.requirements }),
  );
  return {
    sessionKey: 'fictional-session',
    version: 1,
    identities: register.identities,
    versions: [
      {
        sessionKey: 'fictional-session',
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: sealed.canonicalJson,
        hash: sealed.hash,
      },
    ],
  };
}

function bindingFor(version: number, digest: string): ReceiptBinding {
  return {
    repository: 'fictional-org/inventory-planner',
    session: 'fictional-session',
    version,
    digest,
  };
}

const writer = {
  status: 'available' as const,
  actorId: 'fictional-writer',
  repository: 'fictional-org/inventory-planner',
  permission: 'write',
  observedAtMs: 1_800_000_000_000,
};

describe('answer approval history replay', () => {
  it('keeps approval bound to the exact current revision through accepted answers and replay', async () => {
    const original = initialHistory();
    const historicalCanonicalJson = original.versions[0]!.canonicalJson;
    const firstRevisionInput = {
      previous: original,
      expectedPreviousVersion: 1,
      answer: { sessionKey: original.sessionKey, ref: 'fictional-answer-1', command: firstCommand },
      revision: {
        summary: 'Fictional inventory planning with item categories',
        statements: [
          {
            id: 'track-items',
            statement: 'Track items by category',
            source: 'fictional-answer-1',
            status: 'decided' as const,
          },
        ],
        tasks: [
          {
            key: 'TASK-01',
            title: 'Track categorized items',
            body: '',
            requirementIds: ['track-items'],
          },
        ],
        assumptions: [],
        openQuestions: [],
      },
    };
    const approvedDraft = reviseDraftFromAnswer(firstRevisionInput);
    const approvedBinding = bindingFor(approvedDraft.version, approvedDraft.current.hash);
    const audit: PlannerApprovalAuditRecord[] = [];
    const recordAudit = async (record: PlannerApprovalAuditRecord) => {
      audit.push(record);
    };

    await expect(
      decidePlannerApproval({
        actorId: writer.actorId,
        requestedBinding: approvedBinding,
        currentBinding: approvedBinding,
        permission: writer,
        recordAudit,
      }),
    ).resolves.toEqual({ status: 'approved', actorId: writer.actorId, binding: approvedBinding });
    expect(audit[0]).toEqual({
      actorId: writer.actorId,
      binding: approvedBinding,
      outcome: 'approved',
      permission: {
        status: 'available',
        actorId: writer.actorId,
        repository: writer.repository,
        permission: 'write',
        observedAtMs: writer.observedAtMs,
      },
    });

    const secondRevisionInput = {
      previous: approvedDraft,
      expectedPreviousVersion: approvedDraft.version,
      answer: {
        sessionKey: approvedDraft.sessionKey,
        ref: 'fictional-answer-2',
        command: secondCommand,
      },
      revision: {
        summary: 'Fictional inventory planning with category history',
        statements: [
          {
            id: 'track-items',
            statement: 'Track items by category and retain category history',
            source: 'fictional-answer-2',
            status: 'decided' as const,
          },
        ],
        tasks: [
          {
            key: 'TASK-01',
            title: 'Track category history',
            body: '',
            requirementIds: ['track-items'],
          },
        ],
        assumptions: [],
        openQuestions: [],
      },
    };
    const currentDraft = reviseDraftFromAnswer(secondRevisionInput);
    expect(currentDraft.version).toBe(approvedDraft.version + 1);
    expect(currentDraft.current.hash).not.toBe(approvedDraft.current.hash);
    const currentBinding = bindingFor(currentDraft.version, currentDraft.current.hash);

    // A duplicate delivery of the accepted answer converges on the same owned history.
    expect(
      reviseDraftFromAnswer({
        ...secondRevisionInput,
        previous: currentDraft,
        expectedPreviousVersion: currentDraft.version,
      }),
    ).toEqual(currentDraft);

    const deniedReplay = await decidePlannerApproval({
      actorId: writer.actorId,
      requestedBinding: approvedBinding,
      currentBinding,
      permission: writer,
      recordAudit,
    });
    expect(deniedReplay).toEqual({ status: 'denied', approval: null });
    expect(audit[1]).toEqual({
      actorId: writer.actorId,
      binding: approvedBinding,
      outcome: 'denied',
      permission: {
        status: 'available',
        actorId: writer.actorId,
        repository: writer.repository,
        permission: 'write',
        observedAtMs: writer.observedAtMs,
      },
    });

    for (const mismatchedBinding of [
      { ...currentBinding, digest: '0'.repeat(64) },
      { ...currentBinding, version: approvedBinding.version, digest: currentBinding.digest },
    ]) {
      await expect(
        decidePlannerApproval({
          actorId: writer.actorId,
          requestedBinding: mismatchedBinding,
          currentBinding,
          permission: writer,
          recordAudit,
        }),
      ).resolves.toEqual({ status: 'denied', approval: null });
      expect(audit.at(-1)).toMatchObject({ binding: mismatchedBinding, outcome: 'denied' });
    }

    await expect(
      decidePlannerApproval({
        actorId: writer.actorId,
        requestedBinding: currentBinding,
        currentBinding,
        permission: writer,
        recordAudit,
      }),
    ).resolves.toEqual({ status: 'approved', actorId: writer.actorId, binding: currentBinding });
    expect(audit.at(-1)).toMatchObject({ binding: currentBinding, outcome: 'approved' });

    await expect(
      decidePlannerApproval({
        actorId: writer.actorId,
        requestedBinding: currentBinding,
        currentBinding,
        permission: writer,
        recordAudit: async () => {
          throw new Error('fictional audit store unavailable');
        },
      }),
    ).resolves.toEqual({ status: 'unavailable', approval: null });

    expect(currentDraft.versions[0]!.canonicalJson).toBe(historicalCanonicalJson);
    expect(currentDraft.versions[0]).toEqual(original.versions[0]);
  });
});
