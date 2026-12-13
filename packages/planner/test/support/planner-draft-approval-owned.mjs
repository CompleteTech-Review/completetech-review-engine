import assert from 'node:assert/strict';
import process from 'node:process';
import { plannerHash, startPlannerFixture } from '../../../db/test/support/planner-fixture.ts';
import { createPlannerProcessor } from '../../src/index.ts';

function previewText(summary) {
  return JSON.stringify({
    schema: 'ctr.planner.preview/v1',
    summary,
    requirements: [
      {
        key: 'REQ-01',
        statement: 'Prepare a synthetic plan.',
        source: 'Fixture',
        status: 'proposed',
      },
    ],
    items: [{ key: 'TASK-01', title: 'Outline the plan', body: '', requirements: ['REQ-01'] }],
    assumptions: [],
    openQuestions: [],
  });
}

async function verifyDraftApprovalLifecycle(fixture) {
  const binding = await fixture.seedBinding();
  const { tenantId, repositoryId, githubAppId } = binding;
  const issueNumber = 7;
  const authorId = 123;
  const authorLogin = 'fixture-author';
  const scope = { tenantId, repositoryId, issueNumber };
  const comments = new Map();
  const postedIds = [];
  const readBackIds = [];
  const permissionChecks = [];

  const client = {
    async getComment(id) {
      const comment = comments.get(id);
      assert.ok(comment);
      if (comment.appId === githubAppId) readBackIds.push(id);
      return { ...comment };
    },
    async getIssue(number) {
      assert.equal(number, issueNumber);
      return { id: 5000 + number, number, authorId, title: 'Synthetic planning issue', body: '' };
    },
    async getPermission(login, actorId) {
      assert.equal(login, authorLogin);
      assert.equal(actorId, authorId);
      const checkedAt = new Date().toISOString();
      permissionChecks.push(checkedAt);
      return { actorId, permission: 'write', checkedAt };
    },
    async listComments(number) {
      assert.equal(number, issueNumber);
      return [...comments.values()].map((comment) => ({ ...comment }));
    },
    async createComment(number, body) {
      assert.equal(number, issueNumber);
      const id = 20_000 + postedIds.length;
      const comment = {
        id,
        issueNumber: number,
        actorId: 321,
        actorLogin: 'planner-fixture[bot]',
        actorType: 'Bot',
        appId: githubAppId,
        body,
      };
      postedIds.push(id);
      comments.set(id, comment);
      return { ...comment };
    },
    close() {},
  };
  const processor = createPlannerProcessor({
    allowedTenants: [tenantId],
    store: fixture.store,
    plannerWrites: false,
    clientFactory: () => client,
  });

  async function storeAndReadPreview(version, summary) {
    const input = { ...scope, previewText: previewText(summary) };
    const stored = await processor.putPreview(input);
    assert.equal(stored.version, version);
    assert.equal(stored.status, 'unverified_preview_stored');
    assert.equal(stored.plannerWrites, false);
    assert.deepEqual(await processor.putPreview(input), stored);

    const readBack = await fixture.store.getDraft(scope);
    assert.ok(readBack);
    assert.equal(readBack.sessionId, stored.sessionId);
    assert.equal(readBack.version, version);
    assert.equal(readBack.contentHash, stored.hash);
    assert.equal(readBack.verificationState, 'unverified_manual_preview');
    assert.equal(plannerHash(readBack.documentJson), stored.hash);
    assert.equal(JSON.parse(readBack.documentJson).summary, summary);
    return stored;
  }

  async function processComment(command, draft, decision) {
    const body = `${command} ${draft.version} ${draft.hash}`;
    const delivery = await fixture.seedDelivery({ binding, body, issueNumber, senderId: authorId });
    comments.set(delivery.commentId, {
      id: delivery.commentId,
      issueNumber,
      actorId: authorId,
      actorLogin: authorLogin,
      actorType: 'User',
      appId: null,
      body,
    });
    const before = postedIds.length;
    const result = await processor.process({ tenantId, referenceId: delivery.referenceId });
    assert.equal(result.kind, 'comment_receipt');
    assert.equal(result.ackable, true);
    assert.equal(result.decision, decision);
    assert.equal(result.plannerWrites, false);
    assert.equal(postedIds.length, before + 1);
    assert.deepEqual(readBackIds, postedIds);
    assert.equal(permissionChecks.length, postedIds.length);
    assert.equal(result.remoteCommentId, postedIds.at(-1));
    const reply = comments.get(result.remoteCommentId);
    assert.ok(
      reply.body.includes('No issues, labels, milestones, Projects, fields or views were created.'),
    );
    if (decision !== 'stale') {
      assert.ok(reply.body.includes(`Draft ${draft.version}, SHA-256 ${draft.hash}.`));
    }

    const { rows } = await fixture.database.transaction(tenantId, (q) =>
      q.query(
        `SELECT receipt.state, receipt.remote_comment_id::integer, receipt.body_hash,
                attempt.requested_version, attempt.requested_hash, attempt.actor_id::integer,
                attempt.actor_login, attempt.permission, attempt.permission_source,
                attempt.permission_checked_at, attempt.outcome
         FROM planner_receipts AS receipt
         JOIN planner_attempts AS attempt ON attempt.id = receipt.attempt_id
           AND attempt.tenant_id = receipt.tenant_id AND attempt.session_id = receipt.session_id
         WHERE receipt.id = $1 AND receipt.session_id = $2`,
        [result.receiptId, draft.sessionId],
      ),
    );
    assert.deepEqual(rows, [
      {
        state: 'verified',
        remote_comment_id: result.remoteCommentId,
        body_hash: plannerHash(reply.body),
        requested_version: draft.version,
        requested_hash: draft.hash,
        actor_id: authorId,
        actor_login: authorLogin,
        permission: 'write',
        permission_source: 'github_live',
        permission_checked_at: new Date(permissionChecks.at(-1)),
        outcome: decision,
      },
    ]);
  }

  async function readAuthorizations(sessionId) {
    const { rows } = await fixture.database.transaction(tenantId, (q) =>
      q.query(
        `SELECT draft.version, draft.content_hash AS hash
         FROM planner_dry_run_authorizations AS approval
         JOIN planner_drafts AS draft ON draft.id = approval.draft_id
           AND draft.tenant_id = approval.tenant_id AND draft.session_id = approval.session_id
         WHERE approval.session_id = $1 ORDER BY draft.version`,
        [sessionId],
      ),
    );
    return rows;
  }

  try {
    const first = await storeAndReadPreview(1, 'Initial synthetic preview');
    assert.deepEqual(await readAuthorizations(first.sessionId), []);
    assert.deepEqual(postedIds, []);
    await processComment('/approve-plan', first, 'dry_run_authorized');
    await processComment('/write', first, 'dry_run_ready');

    const revised = await storeAndReadPreview(2, 'Revised synthetic preview');
    assert.equal(revised.sessionId, first.sessionId);
    assert.notEqual(revised.hash, first.hash);
    await processComment('/write', revised, 'stale');
    const initialAuthorization = { version: first.version, hash: first.hash };
    assert.deepEqual(await readAuthorizations(revised.sessionId), [initialAuthorization]);

    await processComment('/approve-plan', revised, 'dry_run_authorized');
    await processComment('/write', revised, 'dry_run_ready');
    assert.deepEqual(await readAuthorizations(revised.sessionId), [
      initialAuthorization,
      { version: revised.version, hash: revised.hash },
    ]);
  } finally {
    await processor.close();
  }
}

const fixture = await startPlannerFixture();
try {
  await verifyDraftApprovalLifecycle(fixture);
} finally {
  await fixture.close();
}
process.stdout.write(
  JSON.stringify({ verifiedDrafts: 2, liveGitHub: false, realPostgres: true }) + '\n',
);
