import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  PlannerBinding,
  PlannerDecisionInput,
  PlannerDelivery,
  PlannerDraft,
  PlannerOutcome,
  PlannerReceipt,
  PlannerStore,
} from '@ctr/db';
import type { PlannerComment, PlannerCommentClient } from '@ctr/github-app/planner';
import { parsePreviewText, PLANNER_HELP } from '../src/contract.js';
import { createPlannerProcessor } from '../src/runtime.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const referenceId = '22222222-2222-4222-8222-222222222222';
const repositoryId = '33333333-3333-4333-8333-333333333333';
const sessionId = '44444444-4444-4444-8444-444444444444';
const receiptId = '55555555-5555-4555-8555-555555555555';
const input = { tenantId, referenceId };
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const previewText = JSON.stringify({
  schema: 'ctr.planner.preview/v1',
  summary: 'Unverified synthetic operator preview.',
  requirements: [
    { key: 'REQ-01', statement: 'An example requirement.', source: 'Operator', status: 'proposed' },
  ],
  items: [{ key: 'TASK-01', title: 'Example task', body: '', requirements: ['REQ-01'] }],
  assumptions: [],
  openQuestions: [],
});
const preview = parsePreviewText(previewText);
const binding: PlannerBinding = {
  app: 'planner',
  repositoryId,
  installationId: '66666666-6666-4666-8666-666666666666',
  githubAppId: 12,
  githubInstallationId: 34,
  githubRepositoryId: 56,
  owner: 'synthetic',
  repo: 'planner-example',
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

/** A protocol double, not evidence of database atomicity, grants or durability. */
function harness(command = `/approve-plan 1 ${preview.hash}`) {
  const events: string[] = [];
  const draft: PlannerDraft = {
    tenantId,
    sessionId,
    repositoryId,
    issueNumber: 7,
    version: 1,
    contentHash: preview.hash,
    documentJson: preview.canonicalJson,
    verificationState: 'unverified_manual_preview',
    binding: { ...binding },
  };
  const delivery: PlannerDelivery = {
    tenantId,
    referenceId,
    deliveryId: '77777777-7777-4777-8777-777777777777',
    event: 'issue_comment',
    action: 'created',
    payload: { sender: { type: 'User', login: 'actor' }, comment: { user: { type: 'User' } } },
    rawBody: Buffer.from('{}'),
    retryBlocked: false,
    observationFence: '1',
    rawSha256: sha256('{}'),
    issueNumber: 7,
    commentId: 91,
    senderId: 42,
    commentAuthorId: 42,
    commentBody: command,
    binding: { ...binding },
  };
  let receipt: PlannerReceipt | undefined;
  const decisions: PlannerDecisionInput[] = [];
  const comments: PlannerComment[] = [];
  const live: PlannerComment = {
    id: 91,
    issueNumber: 7,
    actorId: 42,
    actorLogin: 'actor',
    actorType: 'User',
    body: command,
    appId: null,
  };
  const flags = {
    permission: 'write' as 'admin' | 'maintain' | 'write' | 'read' | 'none',
    permissionUnavailable: false,
    permissionActorMismatch: false,
    bindingAllowed: true,
    claimBusy: false,
    sendIntentAllowed: true,
    failCreateAfterAccept: false,
    badReadback: false,
    failComplete: false,
    failedInventory: false,
    completeGate: undefined as ReturnType<typeof deferred<void>> | undefined,
    ignoreGate: undefined as ReturnType<typeof deferred<void>> | undefined,
  };
  const store: PlannerStore = {
    async beginInterviewRegistration() {
      events.push('registration:fence');
      return { registrationFence: '7' };
    },
    async getInterviewRound() {
      return null;
    },
    async registerInterviewRound() {
      return { roundId: sessionId };
    },
    async recordInterviewDecision() {
      return { id: receiptId, outcome: 'accepted' };
    },
    async loadDelivery() {
      events.push('load');
      return delivery;
    },
    async ignoreDelivery(value) {
      events.push(`ignore:${value.reason}`);
      await flags.ignoreGate?.promise;
      return { auditId: '88888888-8888-4888-8888-888888888888' };
    },
    async putPreview(value) {
      events.push('put');
      return { ...draft, documentJson: value.documentJson, contentHash: value.contentHash };
    },
    async getDraft() {
      events.push('draft');
      return draft;
    },
    async recordDecision(value) {
      events.push('decision');
      decisions.push(structuredClone(value));
      if (!receipt) {
        const outcome: PlannerOutcome =
          value.permissionSource !== 'github_live'
            ? 'permission_unavailable'
            : value.liveCommentHash !== sha256(delivery.commentBody) ||
                value.liveActorId !== delivery.senderId
              ? 'stale'
              : value.command === 'help'
                ? 'help'
                : value.command === 'unsupported'
                  ? 'unsupported'
                  : value.expectedVersion !== draft.version ||
                      value.expectedHash !== draft.contentHash
                    ? 'stale'
                    : !['admin', 'maintain', 'write'].includes(value.permission)
                      ? 'denied'
                      : value.command === 'approve_dry_run'
                        ? 'dry_run_authorized'
                        : 'dry_run_ready';
        const marker = `<!-- ctr-planner:${receiptId} -->`;
        const body = `${value.replyBodies[outcome]}\n${marker}`;
        receipt = {
          id: receiptId,
          tenantId,
          sessionId,
          repositoryId,
          issueNumber: 7,
          version: draft.version,
          contentHash: draft.contentHash,
          outcome,
          body,
          bodyHash: sha256(body),
          marker,
          state: 'pending',
          remoteCommentId: null,
          binding: { ...binding },
        };
      }
      return { outcome: receipt.outcome, receipt };
    },
    async claimReceipt() {
      events.push('claim');
      if (!receipt) throw new Error('Test receipt missing');
      if (flags.claimBusy) return { mode: 'busy', receipt };
      if (receipt.state === 'verified') return { mode: 'verified', receipt };
      return {
        mode: receipt.state === 'sending' || receipt.state === 'uncertain' ? 'reconcile' : 'send',
        receipt,
        epoch: '1',
      };
    },
    async authorizeReceipt() {
      events.push('authorize');
      return flags.bindingAllowed;
    },
    async beginSend() {
      events.push('begin');
      if (!flags.sendIntentAllowed) return false;
      if (receipt) receipt = { ...receipt, state: 'sending' };
      return true;
    },
    async releaseBeforeSend() {
      events.push('release');
      return true;
    },
    async resolveNoEffect() {
      events.push('no-effect');
      if (receipt) receipt = { ...receipt, state: 'pending' };
      return true;
    },
    async markUncertain() {
      events.push('uncertain');
      if (receipt) receipt = { ...receipt, state: 'uncertain' };
      return true;
    },
    async completeReceipt(value) {
      events.push('complete:begin');
      await flags.completeGate?.promise;
      if (flags.failComplete || !receipt) throw new Error('Synthetic commit unavailable');
      receipt = { ...receipt, state: 'verified', remoteCommentId: value.remoteCommentId };
      events.push('complete:committed');
      return receipt;
    },
  };
  const client: PlannerCommentClient = {
    async getComment(id) {
      events.push(`get:${id}`);
      if (id === live.id) return { ...live };
      const comment = comments.find((item) => item.id === id);
      if (!comment) throw new Error('Synthetic comment missing');
      return flags.badReadback ? { ...comment, body: 'Unexpected changed body' } : { ...comment };
    },
    async getIssue(number) {
      events.push('issue');
      return { id: 123, number, authorId: 42, title: 'Synthetic', body: '' };
    },
    async getPermission(_login, actorId) {
      events.push('permission');
      if (flags.permissionUnavailable) throw new Error('Synthetic permission outage');
      return {
        actorId: flags.permissionActorMismatch ? actorId + 1 : actorId,
        permission: flags.permission,
        checkedAt: new Date().toISOString(),
      };
    },
    async listComments() {
      events.push('inventory');
      if (flags.failedInventory) throw new Error('Synthetic bounded inventory failure');
      return comments.map((comment) => ({ ...comment }));
    },
    async createComment(number, body) {
      events.push('post');
      const comment: PlannerComment = {
        id: 900 + comments.length,
        issueNumber: number,
        actorId: 13,
        actorLogin: 'planner[bot]',
        actorType: 'Bot',
        appId: 12,
        body,
      };
      comments.push(comment);
      if (flags.failCreateAfterAccept) throw new Error('Synthetic lost response');
      return { ...comment };
    },
    close() {
      events.push('client:close');
    },
  };
  const processor = createPlannerProcessor({
    allowedTenants: [tenantId],
    store,
    clientFactory: () => client,
  });
  return {
    processor,
    store,
    client,
    flags,
    events,
    decisions,
    comments,
    live,
    delivery,
    draft,
    receipt: () => receipt,
  };
}

describe('actual planner processor with protocol doubles', () => {
  it('registers an operator round only after reading the exact app-owned issue comment', async () => {
    const h = harness();
    const body = 'Question 5: Choose\n- [ ] 5A Yes\n- [ ] 5B No';
    Object.assign(h.live, {
      actorType: 'Bot',
      actorId: 420,
      actorLogin: 'planner[bot]',
      appId: 12,
      body,
    });
    const register = vi.spyOn(h.store, 'registerInterviewRound');
    const roundText = JSON.stringify({
      sessionKey: 'synthetic',
      roundLimit: 1,
      roundNumber: 1,
      commentId: 91,
      body,
      questions: [
        {
          question: 5,
          position: 1,
          specialistId: 'writer',
          prompt: 'Choose',
          options: [
            { key: 'A', text: 'Yes' },
            { key: 'B', text: 'No' },
          ],
        },
      ],
      engagements: [{ specialistId: 'writer', reason: 'Synthetic' }],
      tenantId: 'attacker',
    });
    expect(
      await h.processor.registerInterviewRound({
        tenantId,
        repositoryId,
        issueNumber: 7,
        roundText,
      }),
    ).toMatchObject({ status: 'interview_round_registered', plannerWrites: false });
    expect(register).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        repositoryId,
        issueNumber: 7,
        liveAppId: 12,
        liveActorId: 420,
        liveCommentHash: sha256(body),
        registrationFence: '7',
      }),
      expect.any(AbortSignal),
    );
    expect(h.events).not.toContain('post');
    expect(h.events.indexOf('registration:fence')).toBeLessThan(h.events.indexOf('issue'));
    expect(h.events.indexOf('registration:fence')).toBeLessThan(h.events.indexOf('get:91'));
    await h.processor.close();
  });

  it.each(['appId', 'actorType', 'issueNumber', 'body'] as const)(
    'refuses registration when live %s is wrong',
    async (field) => {
      const h = harness();
      const body = '- [ ] 5A Yes\n- [ ] 5B No';
      Object.assign(h.live, {
        actorType: 'Bot',
        actorId: 420,
        actorLogin: 'planner[bot]',
        appId: 12,
        body,
      });
      Object.assign(h.live, {
        [field]: field === 'body' ? 'different' : field === 'actorType' ? 'User' : 999,
      });
      const register = vi.spyOn(h.store, 'registerInterviewRound');
      const roundText = JSON.stringify({
        sessionKey: 'synthetic',
        roundLimit: 1,
        roundNumber: 1,
        commentId: 91,
        body,
        questions: [],
        engagements: [],
      });
      await expect(
        h.processor.registerInterviewRound({ tenantId, repositoryId, issueNumber: 7, roundText }),
      ).rejects.toThrow(
        field === 'body' ? 'Planner runtime registration_conflict' : 'Planner runtime unavailable',
      );
      expect(register).not.toHaveBeenCalled();
      await h.processor.close();
    },
  );

  it('reports a fixed registration conflict when the store fences a concurrent change', async () => {
    const h = harness();
    const body = 'Question 5: Choose\n- [ ] 5A Yes\n- [ ] 5B No';
    Object.assign(h.live, {
      actorType: 'Bot',
      actorId: 420,
      actorLogin: 'planner[bot]',
      appId: 12,
      body,
    });
    vi.spyOn(h.store, 'registerInterviewRound').mockRejectedValue(
      Object.assign(new Error('private detail'), { reason: 'conflict' }),
    );
    const roundText = JSON.stringify({
      sessionKey: 'synthetic',
      roundLimit: 1,
      roundNumber: 1,
      commentId: 91,
      body,
      questions: [],
      engagements: [],
    });
    await expect(
      h.processor.registerInterviewRound({ tenantId, repositoryId, issueNumber: 7, roundText }),
    ).rejects.toMatchObject({
      reason: 'registration_conflict',
      message: 'Planner runtime registration_conflict',
    });
    await h.processor.close();
  });

  it('checks the human editor, app-owned round, live content and live timestamp before recording', async () => {
    const h = harness('- [x] 5A Yes\n- [ ] 5B No');
    Object.assign(h.delivery, {
      action: 'edited',
      commentAuthorId: 420,
      payload: {
        sender: { id: 42, type: 'User', login: 'actor' },
        comment: { user: { id: 420, type: 'Bot' } },
      },
    });
    Object.assign(h.live, {
      actorType: 'Bot',
      actorId: 420,
      actorLogin: 'planner[bot]',
      appId: 12,
      updatedAt: '2026-12-24T10:00:00Z',
    });
    vi.spyOn(h.store, 'getInterviewRound').mockResolvedValue({
      roundId: sessionId,
      body: '- [ ] 5A Yes\n- [ ] 5B No',
      questions: [{ question: 5, options: ['A', 'B'] }],
    });
    const decision = vi.spyOn(h.store, 'recordInterviewDecision');
    expect(await h.processor.process(input)).toMatchObject({
      kind: 'interview_answer',
      decision: 'accepted',
      ackable: true,
      plannerWrites: false,
    });
    expect(decision).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 42,
        actorLogin: 'actor',
        liveActorId: 420,
        liveAppId: 12,
        liveCommentHash: sha256(h.delivery.commentBody),
        liveUpdatedAt: '2026-12-24T10:00:00Z',
        liveReadConfirmed: true,
        liveScopeMatches: true,
        liveActorIsBot: true,
        permission: 'write',
        permissionSource: 'github_live',
      }),
      expect.any(AbortSignal),
    );
    expect(h.events).not.toContain('post');
    await h.processor.close();
  });

  it.each(['appId', 'actorId', 'actorType', 'issueNumber', 'body'] as const)(
    'cannot grant live permission when round comment %s differs',
    async (field) => {
      const h = harness('- [x] 5A Yes');
      Object.assign(h.delivery, {
        action: 'edited',
        commentAuthorId: 420,
        payload: {
          sender: { id: 42, type: 'User', login: 'actor' },
          comment: { user: { id: 420, type: 'Bot' } },
        },
      });
      Object.assign(h.live, {
        actorType: 'Bot',
        actorId: 420,
        actorLogin: 'planner[bot]',
        appId: 12,
      });
      Object.assign(h.live, {
        [field]: field === 'body' ? 'different' : field === 'actorType' ? 'User' : 999,
      });
      vi.spyOn(h.store, 'getInterviewRound').mockResolvedValue({
        roundId: sessionId,
        body: 'baseline',
        questions: [],
      });
      const decision = vi
        .spyOn(h.store, 'recordInterviewDecision')
        .mockResolvedValue({ id: receiptId, outcome: 'stale' });
      expect(await h.processor.process(input)).toMatchObject({
        decision: 'stale',
        ackable: true,
      });
      expect(decision).toHaveBeenCalledWith(
        expect.objectContaining({ permissionSource: 'unresolved', liveReadConfirmed: true }),
        expect.any(AbortSignal),
      );
      expect(h.events).not.toContain('permission');
      await h.processor.close();
    },
  );

  it.each(['comment', 'issue', 'permission'] as const)(
    'leaves the edited round unacknowledged when the live %s read fails',
    async (failure) => {
      const h = harness('Question 5: Choose\n- [x] 5A Yes\n- [ ] 5B No');
      Object.assign(h.delivery, {
        action: 'edited',
        commentAuthorId: 420,
        payload: {
          sender: { id: 42, type: 'User', login: 'actor' },
          comment: { user: { id: 420, type: 'Bot' } },
        },
      });
      Object.assign(h.live, {
        actorType: 'Bot',
        actorId: 420,
        actorLogin: 'planner[bot]',
        appId: 12,
        updatedAt: '2026-12-24T10:00:00Z',
      });
      vi.spyOn(h.store, 'getInterviewRound').mockResolvedValue({
        roundId: sessionId,
        body: 'baseline',
        questions: [],
      });
      const decision = vi
        .spyOn(h.store, 'recordInterviewDecision')
        .mockResolvedValue({ id: receiptId, outcome: 'unavailable' });
      if (failure === 'comment')
        vi.spyOn(h.client, 'getComment').mockRejectedValue(new Error('outage'));
      if (failure === 'issue')
        vi.spyOn(h.client, 'getIssue').mockRejectedValue(new Error('outage'));
      if (failure === 'permission') h.flags.permissionUnavailable = true;
      expect(await h.processor.process(input)).toMatchObject({
        kind: 'interview_answer',
        decision: 'unavailable',
        ackable: false,
      });
      expect(decision).toHaveBeenCalledWith(
        expect.objectContaining({
          permissionSource: 'unresolved',
          liveReadConfirmed: failure !== 'comment',
        }),
        expect.any(AbortSignal),
      );
      await h.processor.close();
    },
  );

  it.each([
    ['approve-plan', 'dry_run_authorized'],
    ['write', 'dry_run_ready'],
  ] as const)(
    'handles /%s as dry-run only and confirms read-back before acknowledgement',
    async (command, outcome) => {
      const h = harness(`/${command} 1 ${preview.hash}`);
      const result = await h.processor.process(input);
      expect(result).toMatchObject({
        kind: 'comment_receipt',
        decision: outcome,
        ackable: true,
        plannerWrites: false,
        remoteCommentId: 900,
      });
      expect(h.events.indexOf('decision')).toBeLessThan(h.events.indexOf('begin'));
      expect(h.events.indexOf('begin')).toBeLessThan(h.events.indexOf('post'));
      expect(h.events.indexOf('post')).toBeLessThan(h.events.indexOf('get:900'));
      expect(h.events.indexOf('get:900')).toBeLessThan(h.events.indexOf('complete:committed'));
      expect(h.comments).toHaveLength(1);
      expect(h.comments[0]!.body).toContain(
        'No issues, labels, milestones, Projects, fields or views were created.',
      );
      expect(h.decisions[0]).toMatchObject({
        permission: 'write',
        permissionSource: 'github_live',
        liveActorId: 42,
        liveCommentHash: sha256(h.delivery.commentBody),
      });
      expect(h.events.at(-1)).toBe('client:close');
      await h.processor.close();
    },
  );

  it.each(['read', 'none'] as const)('does not authorize a %s actor', async (permission) => {
    const h = harness();
    h.flags.permission = permission;
    expect(await h.processor.process(input)).toMatchObject({
      decision: 'denied',
      plannerWrites: false,
    });
    // The issue author is actor 42 too; authorship cannot grant approval.
    expect(h.decisions).toHaveLength(1);
    expect(h.decisions[0]).toMatchObject({
      command: 'approve_dry_run',
      liveActorId: 42,
      permission,
      permissionSource: 'github_live',
      expectedVersion: 1,
      expectedHash: preview.hash,
    });
    expect(h.events.indexOf('permission')).toBeLessThan(h.events.indexOf('decision'));
    expect(h.receipt()!.body).toContain('No authorization was recorded');
    await h.processor.close();
  });

  it('does not authorize a permission response for another actor', async () => {
    const h = harness();
    h.flags.permissionActorMismatch = true;
    expect(await h.processor.process(input)).toMatchObject({
      decision: 'permission_unavailable',
      plannerWrites: false,
    });
    expect(h.decisions[0]).toMatchObject({ permissionSource: 'unresolved', permission: 'none' });
    expect(h.receipt()!.body).not.toContain('authorization recorded');
    await h.processor.close();
  });

  it('records an unavailable permission source separately from a verified denial', async () => {
    const h = harness();
    h.flags.permissionUnavailable = true;
    expect(await h.processor.process(input)).toMatchObject({ decision: 'permission_unavailable' });
    expect(h.decisions[0]).toMatchObject({ permissionSource: 'unresolved', permission: 'none' });
    await h.processor.close();
  });

  it.each([`/approve-plan 2 ${preview.hash}`, `/write 1 ${'b'.repeat(64)}`])(
    'passes exact stale command identity to the durable decision boundary: %s',
    async (command) => {
      const h = harness(command);
      expect(await h.processor.process(input)).toMatchObject({ decision: 'stale' });
      expect(h.decisions[0]!.expectedHash).toBe(command.split(' ')[2]);
      expect(h.decisions[0]!.expectedVersion).toBe(Number(command.split(' ')[1]));
      await h.processor.close();
    },
  );

  it.each(['body', 'actorId', 'actorType', 'issueNumber'] as const)(
    'never treats changed live comment %s as verified permission',
    async (field) => {
      const h = harness();
      Object.assign(h.live, {
        [field]: field === 'body' ? 'Changed command' : field === 'actorType' ? 'Bot' : 999,
      });
      const result = await h.processor.process(input);
      expect(result).toMatchObject({ decision: 'permission_unavailable' });
      expect(h.events).not.toContain('permission');
      expect(h.decisions[0]!.permissionSource).toBe('unresolved');
      await h.processor.close();
    },
  );

  it.each(['bot', 'non_command'] as const)(
    'audits ignored %s deliveries without any GitHub side effect',
    async (reason) => {
      const h = harness(reason === 'non_command' ? 'Ordinary discussion' : undefined);
      if (reason === 'bot')
        Object.assign(h.delivery, {
          payload: { sender: { type: 'Bot' }, comment: { user: { type: 'Bot' } } },
        });
      expect(await h.processor.process(input)).toMatchObject({
        kind: 'ignored_delivery',
        reason,
        ackable: true,
      });
      expect(h.events).toEqual(['load', `ignore:${reason}`]);
      await h.processor.close();
    },
  );

  it('does not acknowledge an edit if its ignore audit conflicts with registration', async () => {
    const h = harness('Ordinary discussion');
    Object.assign(h.delivery, { action: 'edited' });
    vi.spyOn(h.store, 'ignoreDelivery').mockRejectedValue(new Error('registration conflict'));
    expect(await h.processor.process(input)).toMatchObject({ kind: 'unavailable', ackable: false });
    expect(h.events).not.toContain('post');
    await h.processor.close();
  });

  it('does not claim answer regeneration or non-comment writes for recognized interview input', async () => {
    const h = harness('/answer 5A');
    expect(await h.processor.process(input)).toMatchObject({
      decision: 'unsupported',
      plannerWrites: false,
    });
    expect(h.comments[0]!.body).toContain('No answer or regenerated draft was recorded');
    await h.processor.close();
  });

  it.each(['/answer5A6C', '/write1', '/approve-plan1', '/answer:'])(
    'returns sanitized fixed help for malformed reserved prefix %s',
    async (prefix) => {
      const untrusted = 'synthetic-untrusted-argument-660';
      const h = harness(`${prefix} ${untrusted}`);
      expect(await h.processor.process(input)).toMatchObject({
        kind: 'comment_receipt',
        decision: 'help',
        ackable: true,
        plannerWrites: false,
        remoteCommentId: 900,
      });
      expect(h.decisions).toHaveLength(1);
      expect(h.decisions[0]).toMatchObject({
        command: 'help',
        permissionSource: 'github_live',
        liveCommentHash: sha256(h.delivery.commentBody),
      });
      expect(h.comments).toHaveLength(1);
      expect(h.comments[0]!.body).toBe(
        PLANNER_HELP +
          ' No issues, labels, milestones, Projects, fields or views were created.\n' +
          `<!-- ctr-planner:${receiptId} -->`,
      );
      expect(h.comments[0]!.body).not.toContain(untrusted);
      expect(h.events).not.toContain('ignore:non_command');
      expect(h.events.indexOf('get:900')).toBeLessThan(h.events.indexOf('complete:committed'));
      await h.processor.close();
    },
  );

  it.each([
    'Please /answer5A6C',
    '> /answer5A6C',
    '`/answer5A6C`',
    '```text\n/answer5A6C\n```',
    '    /answer5A6C',
    '/answers 5A',
    '/writer',
    '/write-up',
    '/unrelated',
  ])('audits %j as discussion without a reply', async (source) => {
    const h = harness(source);
    expect(await h.processor.process(input)).toMatchObject({
      kind: 'ignored_delivery',
      reason: 'non_command',
      ackable: true,
    });
    expect(h.events).toEqual(['load', 'ignore:non_command']);
    expect(h.decisions).toEqual([]);
    expect(h.comments).toEqual([]);
    await h.processor.close();
  });

  it('returns the existing verified receipt on replay without a second comment', async () => {
    const h = harness();
    const first = await h.processor.process(input);
    const second = await h.processor.process(input);
    expect(second).toEqual(first);
    expect(h.events.filter((event) => event === 'post')).toHaveLength(1);
    expect(h.comments).toHaveLength(1);
    await h.processor.close();
  });

  it('reconciles a lost successful response by app-owned marker without reposting', async () => {
    const h = harness();
    h.flags.failCreateAfterAccept = true;
    expect(await h.processor.process(input)).toMatchObject({ kind: 'uncertain', ackable: false });
    h.flags.failCreateAfterAccept = false;
    expect(await h.processor.process(input)).toMatchObject({
      kind: 'comment_receipt',
      ackable: true,
    });
    expect(h.events.filter((event) => event === 'post')).toHaveLength(1);
    await h.processor.close();
  });

  it('never blindly reposts when an uncertain send is absent from the inventory', async () => {
    const h = harness();
    h.flags.failCreateAfterAccept = true;
    await h.processor.process(input);
    h.comments.length = 0;
    const posts = h.events.filter((event) => event === 'post').length;
    expect(await h.processor.process(input)).toMatchObject({ kind: 'uncertain', ackable: false });
    expect(h.events.filter((event) => event === 'post')).toHaveLength(posts);
    await h.processor.close();
  });

  it.each(['duplicate', 'edited'] as const)(
    'leaves %s app-owned marker conflicts uncertain',
    async (conflict) => {
      const h = harness();
      h.flags.failCreateAfterAccept = true;
      await h.processor.process(input);
      h.flags.failCreateAfterAccept = false;
      if (conflict === 'duplicate') h.comments.push({ ...h.comments[0]!, id: 901 });
      else h.comments[0] = { ...h.comments[0]!, body: `Changed ${h.receipt()!.marker}` };
      expect(await h.processor.process(input)).toMatchObject({ kind: 'uncertain', ackable: false });
      expect(h.events.filter((event) => event === 'post')).toHaveLength(1);
      await h.processor.close();
    },
  );

  it('does not adopt a human or another App comment as the planner receipt', async () => {
    const h = harness();
    h.flags.failCreateAfterAccept = true;
    await h.processor.process(input);
    h.flags.failCreateAfterAccept = false;
    h.comments[0] = { ...h.comments[0]!, appId: null, actorType: 'User' };
    expect(await h.processor.process(input)).toMatchObject({ kind: 'uncertain', ackable: false });
    expect(h.events.filter((event) => event === 'post')).toHaveLength(1);
    await h.processor.close();
  });

  it('requires exact read-back after successful POST before committing the receipt', async () => {
    const h = harness();
    h.flags.badReadback = true;
    expect(await h.processor.process(input)).toMatchObject({ kind: 'uncertain', ackable: false });
    expect(h.events).not.toContain('complete:committed');
    await h.processor.close();
  });

  it.each(['binding', 'intent', 'inventory', 'lease'] as const)(
    'does not POST after unavailable %s authority',
    async (failure) => {
      const h = harness();
      if (failure === 'binding') h.flags.bindingAllowed = false;
      if (failure === 'intent') h.flags.sendIntentAllowed = false;
      if (failure === 'inventory') h.flags.failedInventory = true;
      if (failure === 'lease') h.flags.claimBusy = true;
      expect(await h.processor.process(input)).toMatchObject({ ackable: false });
      expect(h.events).not.toContain('post');
      await h.processor.close();
    },
  );

  it('durably resolves a send intent when the second authorization fails before POST', async () => {
    const h = harness();
    vi.spyOn(h.store, 'authorizeReceipt').mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await h.processor.process(input)).toMatchObject({ ackable: false });
    expect(h.events).toContain('no-effect');
    expect(h.events).not.toContain('post');
    await h.processor.close();
  });

  it('durably resolves a confirmed intent when cancelled before POST', async () => {
    const h = harness();
    const controller = new AbortController();
    const begin = h.store.beginSend.bind(h.store);
    vi.spyOn(h.store, 'beginSend').mockImplementation(async (...args) => {
      const accepted = await begin(...args);
      controller.abort();
      return accepted;
    });
    expect(await h.processor.process(input, controller.signal)).toMatchObject({ ackable: false });
    expect(h.events).toContain('no-effect');
    expect(h.events).not.toContain('post');
    await h.processor.close();
  });

  it('does not acknowledge a remote comment when the durable receipt commit fails', async () => {
    const h = harness();
    h.flags.failComplete = true;
    expect(await h.processor.process(input)).toMatchObject({ kind: 'uncertain', ackable: false });
    expect(h.events).not.toContain('complete:committed');
    await h.processor.close();
  });

  it('requires a verified durable receipt state, not merely a positive remote ID', async () => {
    const h = harness();
    h.store.completeReceipt = async () => ({
      ...h.receipt()!,
      state: 'sending',
      remoteCommentId: 900,
    });
    expect(await h.processor.process(input)).toMatchObject({ ackable: false });
    await h.processor.close();
  });

  it('does not acknowledge before the durable completion promise settles', async () => {
    const h = harness();
    h.flags.completeGate = deferred<void>();
    let settled = false;
    const work = h.processor.process(input).then((result) => {
      settled = true;
      return result;
    });
    await vi.waitFor(() => expect(h.events).toContain('complete:begin'));
    expect(settled).toBe(false);
    h.flags.completeGate.resolve();
    expect(await work).toMatchObject({ ackable: true });
    await h.processor.close();
  });

  it('does not acknowledge an ignored delivery after caller cancellation during its audit commit', async () => {
    const h = harness('Ordinary discussion');
    h.flags.ignoreGate = deferred<void>();
    const controller = new AbortController();
    const work = h.processor.process(input, controller.signal);
    await vi.waitFor(() => expect(h.events).toContain('ignore:non_command'));
    controller.abort();
    h.flags.ignoreGate.resolve();
    expect(await work).toMatchObject({ ackable: false });
    await h.processor.close();
  });

  it('does not acknowledge after caller cancellation during receipt commit', async () => {
    const h = harness();
    h.flags.completeGate = deferred<void>();
    const controller = new AbortController();
    const work = h.processor.process(input, controller.signal);
    await vi.waitFor(() => expect(h.events).toContain('complete:begin'));
    controller.abort();
    h.flags.completeGate.resolve();
    expect(await work).toMatchObject({ ackable: false });
    expect(h.events).toContain('complete:committed');
    await h.processor.close();
  });

  it('does not acknowledge a verified replay cancelled during claim completion', async () => {
    const h = harness();
    expect(await h.processor.process(input)).toMatchObject({ ackable: true });
    const controller = new AbortController();
    const originalClaim = h.store.claimReceipt;
    h.store.claimReceipt = async (...args) => {
      const result = await originalClaim(...args);
      controller.abort();
      return result;
    };
    expect(await h.processor.process(input, controller.signal)).toMatchObject({ ackable: false });
    expect(h.comments).toHaveLength(1);
    await h.processor.close();
  });

  it('releases a confirmed pre-send lease cancelled during claim completion', async () => {
    const h = harness();
    const controller = new AbortController();
    const originalClaim = h.store.claimReceipt;
    h.store.claimReceipt = async (...args) => {
      const result = await originalClaim(...args);
      controller.abort();
      return result;
    };
    expect(await h.processor.process(input, controller.signal)).toMatchObject({ ackable: false });
    expect(h.events).not.toContain('inventory');
    expect(h.events).toContain('release');
    expect(h.comments).toHaveLength(0);
    await h.processor.close();
  });

  it('retains the admitted delivery identity across later asynchronous dependency work', async () => {
    const h = harness();
    const draftGate = deferred<PlannerDraft | null>();
    h.store.getDraft = async () => {
      h.events.push('draft:held');
      return draftGate.promise;
    };
    const call = { ...input };
    const work = h.processor.process(call);
    await vi.waitFor(() => expect(h.events).toContain('draft:held'));
    call.tenantId = repositoryId;
    call.referenceId = sessionId;
    Object.assign(h.delivery, { senderId: 999, commentBody: '/write 2 ' + 'b'.repeat(64) });
    draftGate.resolve(h.draft);
    await work;
    expect(h.decisions[0]).toMatchObject({
      tenantId,
      referenceId,
      actorId: 42,
      command: 'approve_dry_run',
      expectedVersion: 1,
      expectedHash: preview.hash,
    });
    await h.processor.close();
  });

  it('admits and executes one owned process identity instead of rereading accessors', async () => {
    const h = harness();
    let reads = 0;
    const observed: unknown[] = [];
    h.store.loadDelivery = async (value) => {
      observed.push(value);
      return null;
    };
    await h.processor.process({
      get tenantId() {
        reads++;
        return reads === 1 ? tenantId : repositoryId;
      },
      referenceId,
    });
    expect(reads).toBe(1);
    expect(observed).toEqual([{ tenantId, referenceId }]);
    await h.processor.close();
  });

  it('admits and stores one owned preview identity instead of rereading accessors', async () => {
    const h = harness();
    let reads = 0;
    const observed: unknown[] = [];
    const original = h.store.putPreview;
    h.store.putPreview = async (value, signal) => {
      observed.push(value);
      return original(value, signal);
    };
    await h.processor.putPreview({
      get tenantId() {
        reads++;
        return reads === 1 ? tenantId : repositoryId;
      },
      repositoryId,
      issueNumber: 7,
      previewText,
    });
    expect(reads).toBe(1);
    expect(observed).toEqual([
      {
        tenantId,
        repositoryId,
        issueNumber: 7,
        documentJson: preview.canonicalJson,
        contentHash: preview.hash,
      },
    ]);
    await h.processor.close();
  });

  it('returns fixed input failures rather than accessor exception contents', async () => {
    const h = harness();
    const input = {
      get tenantId(): string {
        throw new Error('PRIVATE_ACCESSOR');
      },
      referenceId,
    };
    await expect(h.processor.process(input)).resolves.toMatchObject({ ackable: false });
    await expect(
      h.processor.putPreview({
        get tenantId(): string {
          throw new Error('PRIVATE_ACCESSOR');
        },
        repositoryId,
        issueNumber: 7,
        previewText,
      }),
    ).rejects.toThrow('Planner runtime invalid_input');
    expect(h.events).toEqual([]);
    await h.processor.close();
  });

  it('does not perform any work for untrusted tenant references or an already-aborted caller', async () => {
    const h = harness();
    expect(await h.processor.process({ tenantId: repositoryId, referenceId })).toMatchObject({
      ackable: false,
    });
    expect(await h.processor.process(input, AbortSignal.abort())).toMatchObject({ ackable: false });
    expect(h.events).toEqual([]);
    await h.processor.close();
  });

  it('bounds outstanding work and drains it before close completes', async () => {
    const h = harness();
    const gate = deferred<PlannerDelivery | null>();
    h.store.loadDelivery = async (_value, signal) => {
      await gate.promise;
      return signal?.aborted ? null : h.delivery;
    };
    const work = Array.from({ length: 4 }, () => h.processor.process(input));
    expect(await h.processor.process(input)).toMatchObject({ kind: 'busy', ackable: false });
    let closed = false;
    const closing = h.processor.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    gate.resolve(null);
    await closing;
    expect(await Promise.all(work)).toEqual(
      Array.from({ length: 4 }, () => ({
        kind: 'unavailable',
        ackable: false,
        plannerWrites: false,
      })),
    );
    expect(await h.processor.process(input)).toMatchObject({ ackable: false });
  });

  it('rejects any attempt to activate non-comment writes', () => {
    const h = harness();
    expect(() =>
      createPlannerProcessor({
        allowedTenants: [tenantId],
        store: h.store,
        plannerWrites: true as false,
      }),
    ).toThrow('Planner runtime configuration');
  });

  it('stores a canonical unverified preview rather than claiming a verified generated plan', async () => {
    const h = harness();
    expect(
      await h.processor.putPreview({ tenantId, repositoryId, issueNumber: 7, previewText }),
    ).toEqual({
      status: 'unverified_preview_stored',
      sessionId,
      version: 1,
      hash: preview.hash,
      plannerWrites: false,
    });
    expect(h.events).toEqual(['put']);
    await h.processor.close();
  });
});
