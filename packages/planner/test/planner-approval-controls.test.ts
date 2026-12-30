import { describe, expect, it, vi } from 'vitest';
import type { ReceiptBinding } from '../src/partial-write-receipt.js';
import type {
  PlannerApprovalAuditRecord,
  PlannerApprovalPermission,
} from '../src/planner-approval-decision.js';
import {
  decidePlannerApprovalFromControl,
  normalizePlannerApprovalGesture,
  type PlannerApprovalGesture,
  type PlannerDraftCommentRecord,
} from '../src/planner-approval-controls.js';

const binding: ReceiptBinding = {
  repository: 'acme/widgets',
  session: 'session-17',
  version: 4,
  digest: 'a'.repeat(64),
};

const controlLabel = 'Approve draft v4';
const uncheckedBody = [
  '## Draft Plan v4',
  '',
  'Summary of proposed work items.',
  '',
  '- [ ] Acknowledge review scope',
  `- [ ] ${controlLabel}`,
  '',
  'Reply with `/approve-plan` to approve this draft.',
].join('\n');

const checkedBody = uncheckedBody.replace(`- [ ] ${controlLabel}`, `- [x] ${controlLabel}`);
const checkedUpperBody = uncheckedBody.replace(`- [ ] ${controlLabel}`, `- [X] ${controlLabel}`);

const registeredComment: PlannerDraftCommentRecord = {
  binding,
  commentId: 'comment-draft-401',
  plannerAuthorId: 'planner-bot-1',
  uncheckedBody,
  controlLabel,
};

const writer: PlannerApprovalPermission = {
  status: 'available',
  actorId: 'user-9',
  repository: binding.repository,
  permission: 'write',
  observedAtMs: 1000,
};

function commandGesture(
  overrides: Partial<Extract<PlannerApprovalGesture, { kind: 'command' }>> = {},
) {
  return {
    kind: 'command' as const,
    repository: binding.repository,
    session: binding.session,
    commentId: 'comment-user-501',
    body: `/approve-plan ${binding.version} ${binding.digest}`,
    ...overrides,
  };
}

function checkboxGesture(
  overrides: Partial<Extract<PlannerApprovalGesture, { kind: 'checkbox' }>> = {},
) {
  return {
    kind: 'checkbox' as const,
    repository: binding.repository,
    session: binding.session,
    commentId: registeredComment.commentId,
    commentAuthorId: registeredComment.plannerAuthorId,
    previousBody: uncheckedBody,
    observedBody: checkedBody,
    ...overrides,
  };
}

describe('planner approval controls', () => {
  it('produces equivalent approved decisions and audits for command and checkbox gestures', async () => {
    const commandAudit = vi.fn(async (_record: PlannerApprovalAuditRecord) => {});
    const checkboxAudit = vi.fn(async (_record: PlannerApprovalAuditRecord) => {});

    const fromCommand = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: commandGesture(),
      currentBinding: binding,
      permission: writer,
      recordAudit: commandAudit,
    });
    const fromCheckbox = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture(),
      currentBinding: binding,
      permission: writer,
      recordAudit: checkboxAudit,
    });

    expect(fromCommand).toEqual({ status: 'approved', actorId: 'user-9', binding });
    expect(fromCheckbox).toEqual(fromCommand);
    expect(commandAudit).toHaveBeenCalledOnce();
    expect(checkboxAudit).toHaveBeenCalledOnce();
    expect(checkboxAudit.mock.calls[0]![0]).toEqual(commandAudit.mock.calls[0]![0]);
  });

  it('accepts uppercase X on the exact designated control line', () => {
    const result = normalizePlannerApprovalGesture({
      registeredComment,
      gesture: checkboxGesture({ observedBody: checkedUpperBody }),
    });

    expect(result).toEqual({
      status: 'normalized',
      gesture: 'checkbox',
      commentId: registeredComment.commentId,
      binding,
    });
  });

  it('rejects checkbox edits that change prose outside the designated control', async () => {
    const recordAudit = vi.fn(async () => {});
    const modifiedBody = checkedBody.replace('Summary of proposed work items.', 'Summary edited.');

    const result = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture({ observedBody: modifiedBody }),
      currentBinding: binding,
      permission: writer,
      recordAudit,
    });

    expect(result).toEqual({ status: 'rejected', reason: 'body_mismatch', approval: null });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('rejects checkbox edits that check multiple controls', async () => {
    const recordAudit = vi.fn(async () => {});
    const bothChecked = checkedBody.replace(
      '- [ ] Acknowledge review scope',
      '- [x] Acknowledge review scope',
    );

    const result = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture({ observedBody: bothChecked }),
      currentBinding: binding,
      permission: writer,
      recordAudit,
    });

    expect(result).toEqual({ status: 'rejected', reason: 'body_mismatch', approval: null });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('rejects checking only a non-designated control or duplicate control labels', () => {
    const wrongControl = uncheckedBody.replace(
      '- [ ] Acknowledge review scope',
      '- [x] Acknowledge review scope',
    );
    expect(
      normalizePlannerApprovalGesture({
        registeredComment,
        gesture: checkboxGesture({ observedBody: wrongControl }),
      }),
    ).toEqual({ status: 'rejected', reason: 'body_mismatch' });

    const duplicateBody = `${uncheckedBody}\n- [ ] ${controlLabel}`;
    expect(
      normalizePlannerApprovalGesture({
        registeredComment: { ...registeredComment, uncheckedBody: duplicateBody },
        gesture: checkboxGesture({
          previousBody: duplicateBody,
          observedBody: duplicateBody.replace(`- [ ] ${controlLabel}`, `- [x] ${controlLabel}`),
        }),
      }),
    ).toEqual({ status: 'rejected', reason: 'invalid_registration' });
  });

  it('rejects copied comments with a different comment identity or author', async () => {
    const recordAudit = vi.fn(async () => {});

    const wrongId = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture({ commentId: 'comment-copied-999' }),
      currentBinding: binding,
      permission: writer,
      recordAudit,
    });
    const wrongAuthor = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture({ commentAuthorId: 'user-attacker' }),
      currentBinding: binding,
      permission: writer,
      recordAudit,
    });

    expect(wrongId).toEqual({ status: 'rejected', reason: 'comment_mismatch', approval: null });
    expect(wrongAuthor).toEqual({
      status: 'rejected',
      reason: 'untrusted_comment_author',
      approval: null,
    });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('rejects repeated checked state and unchanged unchecked state', async () => {
    const recordAudit = vi.fn(async () => {});

    const repeatedChecked = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture({ previousBody: checkedBody, observedBody: checkedBody }),
      currentBinding: binding,
      permission: writer,
      recordAudit,
    });
    const stillUnchecked = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture({ previousBody: uncheckedBody, observedBody: uncheckedBody }),
      currentBinding: binding,
      permission: writer,
      recordAudit,
    });

    expect(repeatedChecked).toEqual({
      status: 'rejected',
      reason: 'not_fresh_transition',
      approval: null,
    });
    expect(stillUnchecked).toEqual({
      status: 'rejected',
      reason: 'not_fresh_transition',
      approval: null,
    });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('denies and audits stale version or digest content for both gestures', async () => {
    const currentBinding: ReceiptBinding = {
      ...binding,
      version: binding.version + 1,
      digest: 'b'.repeat(64),
    };

    for (const gesture of [commandGesture(), checkboxGesture()]) {
      const recordAudit = vi.fn(async () => {});
      const decision = await decidePlannerApprovalFromControl({
        actorId: 'user-9',
        registeredComment,
        gesture,
        currentBinding,
        permission: writer,
        recordAudit,
      });

      expect(decision).toEqual({ status: 'denied', approval: null });
      expect(recordAudit).toHaveBeenCalledOnce();
      expect(recordAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'user-9',
          binding,
          outcome: 'denied',
        }),
      );
    }
  });

  it('rejects gestures whose repository or session does not match the registered draft', async () => {
    const recordAudit = vi.fn(async () => {});

    for (const gesture of [
      commandGesture({ repository: 'acme/other' }),
      commandGesture({ session: 'session-99' }),
      checkboxGesture({ repository: 'acme/other' }),
      checkboxGesture({ session: 'session-99' }),
    ]) {
      const result = await decidePlannerApprovalFromControl({
        actorId: 'user-9',
        registeredComment,
        gesture,
        currentBinding: binding,
        permission: writer,
        recordAudit,
      });
      expect(result).toEqual({ status: 'rejected', reason: 'scope_mismatch', approval: null });
    }
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('denies and audits an author without write permission for both gestures', async () => {
    const reader: PlannerApprovalPermission = { ...writer, permission: 'read' };

    for (const gesture of [commandGesture(), checkboxGesture()]) {
      const recordAudit = vi.fn(async () => {});
      const decision = await decidePlannerApprovalFromControl({
        actorId: 'user-9',
        registeredComment,
        gesture,
        currentBinding: binding,
        permission: reader,
        recordAudit,
      });

      expect(decision).toEqual({ status: 'denied', approval: null });
      expect(recordAudit).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'user-9',
          binding,
          outcome: 'denied',
          permission: expect.objectContaining({ permission: 'read' }),
        }),
      );
    }
  });

  it('uses parsePlannerCommand strictly and rejects non-approval commands', async () => {
    const recordAudit = vi.fn(async () => {});

    for (const body of [
      `/write ${binding.version} ${binding.digest}`,
      '/answer 1A',
      `    /approve-plan ${binding.version} ${binding.digest}`,
      `/approve-plan ${binding.version} ${binding.digest} extra`,
      `/approve-plan 0 ${binding.digest}`,
      `/approve-plan ${binding.version} not-a-digest`,
    ]) {
      const result = await decidePlannerApprovalFromControl({
        actorId: 'user-9',
        registeredComment,
        gesture: commandGesture({ body }),
        currentBinding: binding,
        permission: writer,
        recordAudit,
      });
      expect(result).toEqual({ status: 'rejected', reason: 'invalid_command', approval: null });
    }
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('returns unavailable when audit persistence fails after normalization', async () => {
    const decision = await decidePlannerApprovalFromControl({
      actorId: 'user-9',
      registeredComment,
      gesture: checkboxGesture(),
      currentBinding: binding,
      permission: writer,
      recordAudit: vi.fn(async () => {
        throw new Error('audit store offline');
      }),
    });

    expect(decision).toEqual({ status: 'unavailable', approval: null });
  });
});
