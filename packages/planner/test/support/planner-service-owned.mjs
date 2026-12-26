import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { startPlannerFixture } from '../../../db/test/support/planner-fixture.ts';
import { createPlannerCommentClientInternal } from '../../../github-app/dist/planner-client.js';
import { createPlannerProcessor } from '../../src/runtime.ts';

// These are independently authored synthetic identities and documents. This
// fixture performs actual TCP HTTP, signed App JWTs and PostgreSQL transactions;
// it never contacts GitHub or presents synthetic identity as deployed auth.
const key = generateKeyPairSync('rsa', { modulusLength: 2048 });
let fixture;
let directory;
let privateKeyPath;
const token = `ghs_42_${'a'.repeat(180)}.${'b'.repeat(180)}.${'c'.repeat(150)}-_`;
const repositories = new Map();
const processors = [];
const passed = [];
let postCount = 0;
let requestCount = 0;
let serverFault;

function json(response, value, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}
function checkJwt(request) {
  const parts = String(request.headers.authorization).slice(7).split('.');
  assert.equal(parts.length, 3);
  assert.equal(
    verify(
      'RSA-SHA256',
      Buffer.from(parts[0] + '.' + parts[1]),
      key.publicKey,
      Buffer.from(parts[2], 'base64url'),
    ),
    true,
  );
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  assert.equal(claims.iss, 'Iv1.planner');
  assert.ok(claims.exp > Date.now() / 1000);
}
async function body(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk.toString();
    assert.ok(Buffer.byteLength(text) <= 16 * 1024);
  }
  return JSON.parse(text);
}
const server = createServer((request, response) => {
  void (async () => {
    requestCount++;
    const url = new URL(request.url, 'http://127.0.0.1');
    assert.equal(request.headers['x-github-api-version'], '2026-03-10');
    if (url.pathname === '/app') {
      checkJwt(request);
      json(response, { id: 42 });
      return;
    }
    const installation = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
    if (installation) {
      checkJwt(request);
      assert.equal(request.method, 'POST');
      const state = [...repositories.values()].find(
        (value) => value.binding.githubInstallationId === Number(installation[1]),
      );
      assert.ok(state);
      assert.deepEqual(await body(request), {
        repository_ids: [state.binding.githubRepositoryId],
        permissions: { issues: 'write', metadata: 'read' },
      });
      json(
        response,
        {
          token,
          expires_at: new Date(Date.now() + 3600_000).toISOString(),
          permissions: { issues: 'write', metadata: 'read' },
          repositories: [{ id: state.binding.githubRepositoryId }],
        },
        201,
      );
      return;
    }
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    const route = /^\/repos\/([^/]+)\/([^/]+)(.*)$/.exec(url.pathname);
    assert.ok(route);
    const state = repositories.get(route[1] + '/' + route[2]);
    assert.ok(state);
    const suffix = route[3];
    if (suffix === '') {
      json(response, {
        id: state.binding.githubRepositoryId,
        full_name: state.binding.owner + '/' + state.binding.repo,
        archived: false,
        disabled: false,
      });
      return;
    }
    if (suffix === '/issues/7') {
      if (state.issueUnavailable) {
        json(response, { message: 'Synthetic issue outage' }, 500);
        return;
      }
      json(response, {
        id: 5007,
        number: 7,
        user: { id: 123 },
        title: 'Synthetic planner issue',
        body: '',
      });
      return;
    }
    if (suffix === '/collaborators/fixture-author/permission') {
      if (state.permissionUnavailable) {
        json(response, { message: 'Synthetic permission outage' }, 500);
        return;
      }
      json(response, {
        permission: state.permission,
        user: { id: 123, login: 'fixture-author', type: 'User' },
      });
      return;
    }
    const comment = /^\/issues\/comments\/(\d+)$/.exec(suffix);
    if (comment) {
      if (state.commentUnavailable) {
        json(response, { message: 'Synthetic comment outage' }, 500);
        return;
      }
      const item = state.comments.find((value) => value.id === Number(comment[1]));
      assert.ok(item);
      if (state.holdComment === item.id) {
        state.heldResponse = response;
        state.markHeld();
        return;
      }
      json(response, item);
      return;
    }
    if (suffix === '/issues/7/comments' && request.method === 'GET') {
      assert.equal(url.searchParams.get('page'), '1');
      json(response, state.comments);
      return;
    }
    if (suffix === '/issues/7/comments' && request.method === 'POST') {
      const input = await body(request);
      postCount++;
      if (state.holdRateNextPost) {
        state.holdRateNextPost = false;
        state.releaseRateResponse = () => {
          response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
          response.end(JSON.stringify({ message: 'Synthetic rate limit' }));
        };
        state.notifyRateHeld();
        return;
      }
      if (state.rateLimitNextPost) {
        state.rateLimitNextPost = false;
        response.writeHead(429, { 'content-type': 'application/json', 'retry-after': '120' });
        response.end(JSON.stringify({ message: 'Synthetic rate limit' }));
        return;
      }
      const item = {
        id: 100_000 + postCount,
        issue_url: `https://api.github.com/repos/${state.binding.owner}/${state.binding.repo}/issues/7`,
        user: { id: 420, login: 'planner[bot]', type: 'Bot' },
        body: input.body,
        performed_via_github_app: { id: 42 },
      };
      state.comments.push(item);
      if (state.loseNextPostResponse) {
        state.loseNextPostResponse = false;
        response.destroy();
      } else json(response, item, 201);
      return;
    }
    throw new Error('Unexpected synthetic GitHub route');
  })().catch((error) => {
    serverFault ??= error;
    if (!response.headersSent)
      json(response, { error: 'Synthetic protocol assertion failed' }, 500);
    else response.destroy();
  });
});

async function deadline(work) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Planner fixture deadline')), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
const preview = (summary = 'Independently authored synthetic preview') =>
  JSON.stringify({
    schema: 'ctr.planner.preview/v1',
    summary,
    requirements: [
      { key: 'REQ-01', statement: 'Synthetic requirement', source: 'Operator', status: 'proposed' },
    ],
    items: [{ key: 'TASK-01', title: 'Synthetic task', body: '', requirements: ['REQ-01'] }],
    assumptions: [],
    openQuestions: [],
  });

try {
  fixture = await startPlannerFixture();
  directory = await mkdtemp(join(tmpdir(), 'planner-http-'));
  privateKeyPath = join(directory, 'planner.pem');
  await writeFile(privateKeyPath, key.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
    mode: 0o600,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const loopback = `http://127.0.0.1:${address.port}`;
  async function scenario(options = {}) {
    const binding = await fixture.seedBinding({ app: options.app ?? 'planner' });
    const state = { binding, comments: [], permission: 'write', loseNextPostResponse: false };
    repositories.set(binding.owner + '/' + binding.repo, state);
    function makeProcessor(store = fixture.store) {
      const processor = createPlannerProcessor({
        allowedTenants: [binding.tenantId],
        store,
        clientFactory: (trustedBinding) =>
          createPlannerCommentClientInternal(
            trustedBinding,
            {
              CTR_PLANNER_APP_CLIENT_ID: 'Iv1.planner',
              CTR_PLANNER_APP_PRIVATE_KEY_PATH: privateKeyPath,
            },
            async (input, init) => {
              const original = new URL(String(input));
              assert.equal(original.origin, 'https://api.github.com');
              assert.equal(init.redirect, 'error');
              return globalThis.fetch(loopback + original.pathname + original.search, init);
            },
          ),
      });
      processors.push(processor);
      return processor;
    }
    const processor = makeProcessor();
    let draft;
    if (binding.app === 'planner') {
      draft = await processor.putPreview({
        tenantId: binding.tenantId,
        repositoryId: binding.repositoryId,
        issueNumber: 7,
        previewText: preview(),
      });
    }
    const command = draft
      ? `/approve-plan ${draft.version} ${draft.hash}`
      : '/approve-plan 1 ' + 'a'.repeat(64);
    const delivery = await fixture.seedDelivery({ binding, body: command });
    state.comments.push({
      id: delivery.commentId,
      issue_url: `https://api.github.com/repos/${binding.owner}/${binding.repo}/issues/7`,
      user: { id: 123, login: 'fixture-author', type: 'User' },
      body: command,
      performed_via_github_app: null,
    });
    return {
      binding,
      state,
      processor,
      draft,
      delivery,
      makeProcessor,
      input: { tenantId: binding.tenantId, referenceId: delivery.referenceId },
    };
  }
  // Registration and delivery share a per-comment acquisition boundary.
  // Hold each side before its durable decision to exercise both orderings.
  for (const ordering of ['edit-before-seal', 'seal-before-ignore', 'seal-before-command']) {
    const race = await scenario();
    const baseline = 'Question 5: Choose\n- [ ] 5A Yes\n- [ ] 5B No';
    const botComment = {
      id: race.delivery.commentId + 2_000_000,
      issue_url: `https://api.github.com/repos/${race.binding.owner}/${race.binding.repo}/issues/7`,
      user: { id: 420, login: 'planner[bot]', type: 'Bot' },
      performed_via_github_app: { id: 42 },
      body: baseline,
    };
    race.state.comments.push(botComment);
    const roundText = JSON.stringify({
      sessionKey: 'registration-race',
      roundLimit: 1,
      roundNumber: 1,
      commentId: botComment.id,
      body: baseline,
      engagements: [{ specialistId: 'writer', reason: 'Synthetic' }],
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
    });
    const registrationInput = {
      tenantId: race.binding.tenantId,
      repositoryId: race.binding.repositoryId,
      issueNumber: 7,
      roundText,
    };
    const selected = baseline.replace('[ ] 5A', '[x] 5A');
    const eventTime = new Date(Math.floor(Date.now() / 1000) * 1000 - 3000)
      .toISOString()
      .replace('.000Z', 'Z');
    async function seedEdit(body) {
      const edit = await fixture.seedDelivery({
        binding: race.binding,
        commentId: botComment.id,
        body,
        action: 'edited',
        authorId: 420,
        userType: 'Bot',
        senderType: 'User',
        rawTransform(payload) {
          payload.comment.updated_at = eventTime;
          return payload;
        },
        projectionTransform(payload) {
          payload.comment.updated_at = eventTime;
          return payload;
        },
      });
      return { tenantId: race.binding.tenantId, referenceId: edit.referenceId };
    }
    let release;
    let announce;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const held = new Promise((resolve) => {
      announce = resolve;
    });
    if (ordering === 'edit-before-seal') {
      const registration = race
        .makeProcessor({
          ...fixture.store,
          async registerInterviewRound(...args) {
            announce();
            await gate;
            return fixture.store.registerInterviewRound(...args);
          },
        })
        .registerInterviewRound(registrationInput);
      void registration.catch(() => {});
      try {
        await deadline(held);
        botComment.body = selected;
        botComment.updated_at = eventTime;
        const edit = await seedEdit(selected);
        assert.equal((await race.processor.process(edit)).kind, 'ignored_delivery');
      } finally {
        release();
      }
      await assert.rejects(registration, { reason: 'registration_conflict' });
      const rounds = await fixture.database.transaction(race.binding.tenantId, (q) =>
        q.query('SELECT count(*)::int AS count FROM planner_interview_rounds WHERE tenant_id=$1', [
          race.binding.tenantId,
        ]),
      );
      assert.equal(rounds.rows[0].count, 0);
      // Recovery is explicit: the operator preserves the selection, restores the
      // unchecked body and retries registration, then the actor reapplies it.
      botComment.body = baseline;
      assert.equal(
        (await race.processor.registerInterviewRound(registrationInput)).status,
        'interview_round_registered',
      );
      botComment.body = selected;
      const recovered = await seedEdit(selected);
      assert.equal((await race.processor.process(recovered)).decision, 'accepted');
    } else {
      botComment.updated_at = eventTime;
      const edit = await seedEdit(ordering === 'seal-before-command' ? '/answer 5A' : baseline);
      const pending = race
        .makeProcessor({
          ...fixture.store,
          async ignoreDelivery(...args) {
            announce();
            await gate;
            return fixture.store.ignoreDelivery(...args);
          },
          async recordDecision(...args) {
            announce();
            await gate;
            return fixture.store.recordDecision(...args);
          },
        })
        .process(edit);
      try {
        await deadline(held);
        assert.equal(
          (await race.processor.registerInterviewRound(registrationInput)).status,
          'interview_round_registered',
        );
      } finally {
        release();
      }
      assert.equal((await pending).ackable, false);
      const retried = await race.processor.process(edit);
      assert.equal(retried.decision, ordering === 'seal-before-command' ? 'stale' : 'invalid');
      assert.equal(retried.ackable, true);
    }
    passed.push(`registration_${ordering}`);
  }
  // Import a real app-owned round, then exercise the signed webhook processor
  // against the same owned PostgreSQL and loopback GitHub protocol as commands.
  {
    const interview = await scenario();
    const roundBody =
      'Synthetic round\nQuestion 5: Pick one\n- [ ] 5A Alpha\n- [ ] 5B Beta\nQuestion 6: Pick another\n- [ ] 6A One\n- [ ] 6B Two';
    const roundComment = {
      id: interview.delivery.commentId + 1_000_000,
      issue_url: `https://api.github.com/repos/${interview.binding.owner}/${interview.binding.repo}/issues/7`,
      user: { id: 420, login: 'planner[bot]', type: 'Bot' },
      performed_via_github_app: { id: 42 },
      body: roundBody,
    };
    interview.state.comments.push(roundComment);
    const roundText = JSON.stringify({
      sessionKey: 'synthetic-interview',
      roundLimit: 2,
      roundNumber: 1,
      commentId: roundComment.id,
      body: roundBody,
      engagements: [{ specialistId: 'writer', reason: 'Synthetic scope' }],
      questions: [
        {
          question: 5,
          position: 1,
          specialistId: 'writer',
          prompt: 'Pick one',
          options: [
            { key: 'A', text: 'Alpha' },
            { key: 'B', text: 'Beta' },
          ],
        },
        {
          question: 6,
          position: 2,
          specialistId: 'writer',
          prompt: 'Pick another',
          options: [
            { key: 'A', text: 'One' },
            { key: 'B', text: 'Two' },
          ],
        },
      ],
    });
    const postsBeforeInterview = postCount;
    const mismatchedPrompt = JSON.parse(roundText);
    mismatchedPrompt.questions[0].prompt = 'A different question';
    await assert.rejects(() =>
      interview.processor.registerInterviewRound({
        tenantId: interview.binding.tenantId,
        repositoryId: interview.binding.repositoryId,
        issueNumber: 7,
        roundText: JSON.stringify(mismatchedPrompt),
      }),
    );
    const registration = await interview.processor.registerInterviewRound({
      tenantId: interview.binding.tenantId,
      repositoryId: interview.binding.repositoryId,
      issueNumber: 7,
      roundText,
    });
    assert.equal(registration.status, 'interview_round_registered');
    const baseSecond = Math.floor(Date.now() / 1000) * 1000;
    async function editRound(body, secondsAgo) {
      const updatedAt = new Date(baseSecond - secondsAgo * 1000)
        .toISOString()
        .replace('.000Z', 'Z');
      roundComment.body = body;
      roundComment.updated_at = updatedAt;
      const delivery = await fixture.seedDelivery({
        binding: interview.binding,
        commentId: roundComment.id,
        body,
        action: 'edited',
        authorId: 420,
        userType: 'Bot',
        senderType: 'User',
        rawTransform(payload) {
          payload.comment.updated_at = updatedAt;
          return payload;
        },
        projectionTransform(payload) {
          payload.comment.updated_at = updatedAt;
          return payload;
        },
      });
      return { tenantId: interview.binding.tenantId, referenceId: delivery.referenceId };
    }
    const selected = roundBody.replace('[ ] 5A', '[x] 5A').replace('[ ] 6B', '[x] 6B');
    const answer = await editRound(selected, 20);
    const accepted = await interview.processor.process(answer);
    assert.equal(accepted.decision, 'accepted');
    assert.equal(accepted.ackable, true);
    const answerRows = await fixture.database.transaction(interview.binding.tenantId, (q) =>
      q.query(
        'SELECT q.question_number,a.option_key FROM planner_interview_answers a JOIN planner_interview_questions q ON q.tenant_id=a.tenant_id AND q.id=a.question_id WHERE a.tenant_id=$1 ORDER BY q.question_number',
        [interview.binding.tenantId],
      ),
    );
    assert.deepEqual(answerRows.rows, [
      { question_number: 5, option_key: 'A' },
      { question_number: 6, option_key: 'B' },
    ]);
    assert.deepEqual(await interview.processor.process(answer), accepted);
    interview.state.permission = 'read';
    const denied = await editRound(
      roundBody.replace('[ ] 5B', '[x] 5B').replace('[ ] 6A', '[x] 6A'),
      19,
    );
    assert.equal((await interview.processor.process(denied)).decision, 'denied');
    interview.state.permission = 'write';
    const invalid = await editRound(roundBody.replace('[ ] 5A', '[x] 5A'), 18);
    assert.equal((await interview.processor.process(invalid)).decision, 'invalid');
    const invalidText = await editRound(selected.replace('Synthetic round', 'Changed round'), 17);
    assert.equal((await interview.processor.process(invalidText)).decision, 'invalid');
    const collision = await editRound(selected, 17);
    assert.equal((await interview.processor.process(collision)).decision, 'stale');
    const older = await editRound(selected, 20);
    assert.equal((await interview.processor.process(older)).decision, 'stale');
    const invalidPrompt = await editRound(
      selected.replace('Question 5: Pick one', 'Question 5: Different'),
      16,
    );
    assert.equal((await interview.processor.process(invalidPrompt)).decision, 'invalid');
    roundComment.performed_via_github_app = { id: 999 };
    const wrongApp = await editRound(selected, 15);
    assert.equal((await interview.processor.process(wrongApp)).decision, 'stale');
    roundComment.performed_via_github_app = { id: 42 };
    for (const [field, secondsAgo] of [
      ['commentUnavailable', 14],
      ['issueUnavailable', 13],
      ['permissionUnavailable', 12],
    ]) {
      interview.state[field] = true;
      const pending = await editRound(selected, secondsAgo);
      const unavailable = await interview.processor.process(pending);
      assert.equal(unavailable.decision, 'unavailable');
      assert.equal(unavailable.ackable, false);
      interview.state[field] = false;
      const recovered = await interview.processor.process(pending);
      assert.equal(recovered.decision, 'accepted');
      assert.equal(recovered.ackable, true);
      assert.deepEqual(await interview.processor.process(pending), recovered);
    }

    // An older acquisition cannot commit after a newer one observed a different edit.
    let releaseOld;
    let announceOld;
    const oldHeld = new Promise((resolve) => {
      announceOld = resolve;
    });
    const oldGate = new Promise((resolve) => {
      releaseOld = resolve;
    });
    const holding = interview.makeProcessor({
      ...fixture.store,
      async recordInterviewDecision(...args) {
        announceOld();
        await oldGate;
        return fixture.store.recordInterviewDecision(...args);
      },
    });
    const oldInput = await editRound(
      roundBody.replace('[ ] 5A', '[x] 5A').replace('[ ] 6A', '[x] 6A'),
      11,
    );
    const oldWork = holding.process(oldInput);
    try {
      await deadline(oldHeld);
      const newerInput = await editRound(
        roundBody.replace('[ ] 5B', '[x] 5B').replace('[ ] 6B', '[x] 6B'),
        10,
      );
      assert.equal((await interview.processor.process(newerInput)).decision, 'accepted');
    } finally {
      releaseOld();
    }
    assert.equal((await deadline(oldWork)).ackable, false);
    const staleReplay = await interview.processor.process(oldInput);
    assert.equal(staleReplay.decision, 'stale');
    assert.equal(staleReplay.ackable, true);
    const retainedAnswers = await fixture.database.transaction(interview.binding.tenantId, (q) =>
      q.query('SELECT count(*)::int AS count FROM planner_interview_answers WHERE tenant_id=$1', [
        interview.binding.tenantId,
      ]),
    );
    assert.equal(retainedAnswers.rows[0].count, 10);
    const observations = await fixture.database.transaction(interview.binding.tenantId, (q) =>
      q.query(
        'SELECT outcome, count(*)::int AS count FROM planner_interview_observations WHERE tenant_id=$1 GROUP BY outcome ORDER BY outcome',
        [interview.binding.tenantId],
      ),
    );
    assert.deepEqual(observations.rows, [
      { outcome: 'accepted', count: 5 },
      { outcome: 'denied', count: 1 },
      { outcome: 'invalid', count: 3 },
      { outcome: 'stale', count: 4 },
      { outcome: 'unavailable', count: 3 },
    ]);
    assert.equal(postCount, postsBeforeInterview);
    passed.push('interview_registration_answers_denial_replay');
  }

  const first = await scenario();
  const startPosts = postCount;
  const complete = await first.processor.process(first.input);
  assert.equal(complete.ackable, true);
  assert.equal(complete.decision, 'dry_run_authorized');
  const persisted = await fixture.database.transaction(first.binding.tenantId, (q) =>
    q.query('SELECT state,remote_comment_id FROM planner_receipts WHERE id=$1', [
      complete.receiptId,
    ]),
  );
  assert.equal(persisted.rows[0]?.state, 'verified');
  assert.equal(Number(persisted.rows[0]?.remote_comment_id), complete.remoteCommentId);
  assert.deepEqual(await first.processor.process(first.input), complete);
  assert.equal(postCount - startPosts, 1);
  passed.push('verified_receipt_and_replay');

  const uncertain = await scenario();
  uncertain.state.loseNextPostResponse = true;
  const beforeUncertain = postCount;
  assert.equal((await uncertain.processor.process(uncertain.input)).kind, 'uncertain');
  assert.equal((await uncertain.processor.process(uncertain.input)).ackable, true);
  assert.equal(postCount - beforeUncertain, 1);
  passed.push('lost_response_reconciliation');

  for (const variant of ['absent', 'duplicate', 'conflicting']) {
    const uncertainMarker = await scenario();
    uncertainMarker.state.loseNextPostResponse = true;
    const beforeMarker = postCount;
    assert.equal(
      (await uncertainMarker.processor.process(uncertainMarker.input)).kind,
      'uncertain',
    );
    const created = uncertainMarker.state.comments.find((value) => value.performed_via_github_app);
    assert.ok(created);
    if (variant === 'absent')
      uncertainMarker.state.comments = uncertainMarker.state.comments.filter(
        (value) => value !== created,
      );
    else if (variant === 'duplicate')
      uncertainMarker.state.comments.push({ ...created, id: created.id + 1_000_000 });
    else created.body = `conflicting ${created.body}`;
    const replay = await uncertainMarker.processor.process(uncertainMarker.input);
    assert.equal(replay.kind, 'uncertain');
    assert.equal(replay.ackable, false);
    assert.equal(postCount - beforeMarker, 1);
    passed.push(`uncertain_${variant}_marker`);
  }

  const throttled = await scenario();
  throttled.state.rateLimitNextPost = true;
  const priorPosts = postCount;
  assert.equal((await throttled.processor.process(throttled.input)).ackable, false);
  assert.equal(postCount - priorPosts, 1);
  const requestBeforeRetry = requestCount;
  const blocked = await throttled.processor.process(throttled.input);
  assert.equal(blocked.kind, 'busy');
  assert.equal(requestCount, requestBeforeRetry);
  const duplicateDelivery = await fixture.seedDelivery({
    binding: throttled.binding,
    body: `/approve-plan ${throttled.draft.version} ${throttled.draft.hash}`,
    commentId: throttled.delivery.commentId,
  });
  const duplicateResult = await throttled.processor.process({
    tenantId: throttled.binding.tenantId,
    referenceId: duplicateDelivery.referenceId,
  });
  assert.equal(duplicateResult.kind, 'busy');
  assert.equal(requestCount, requestBeforeRetry);
  assert.equal(postCount - priorPosts, 1);
  const retainedDelay = await fixture.database.transaction(throttled.binding.tenantId, (q) =>
    q.query(
      "SELECT reason,(retry_not_before > clock_timestamp() + interval '100 seconds') AS delayed FROM planner_send_resolutions WHERE tenant_id=$1",
      [throttled.binding.tenantId],
    ),
  );
  assert.deepEqual(retainedDelay.rows, [{ reason: 'rate_limited', delayed: true }]);
  passed.push('rate_limit_deferred_without_remote_retry');

  // Two edits of one comment are admitted before the first 429 is delivered.
  // Hold the second after its live read and decision but before final authorization.
  const race = await scenario();
  race.state.holdRateNextPost = true;
  const rateHeld = new Promise((resolve) => {
    race.state.notifyRateHeld = resolve;
  });
  const firstRace = race.processor.process(race.input);
  await deadline(rateHeld);
  const editedBody = `/write ${race.draft.version} ${race.draft.hash}`;
  race.state.comments.find((comment) => comment.id === race.delivery.commentId).body = editedBody;
  const edited = await fixture.seedDelivery({
    binding: race.binding,
    body: editedBody,
    commentId: race.delivery.commentId,
    action: 'edited',
  });
  let admitSecond;
  const secondAdmitted = new Promise((resolve) => {
    admitSecond = resolve;
  });
  let releaseSecond;
  const secondGate = new Promise((resolve) => {
    releaseSecond = resolve;
  });
  const wrappedStore = {
    ...fixture.store,
    async authorizeReceipt(...args) {
      admitSecond();
      await secondGate;
      return fixture.store.authorizeReceipt(...args);
    },
  };
  const secondProcessor = race.makeProcessor(wrappedStore);
  const secondRace = secondProcessor.process({
    tenantId: race.binding.tenantId,
    referenceId: edited.referenceId,
  });
  await deadline(secondAdmitted);
  const postsAtHold = postCount;
  race.state.releaseRateResponse();
  assert.equal((await deadline(firstRace)).ackable, false);
  releaseSecond();
  assert.equal((await deadline(secondRace)).ackable, false);
  assert.equal(postCount, postsAtHold, 'edited attempt posted during persisted rate delay');
  const duplicate = await fixture.seedDelivery({
    binding: race.binding,
    body: editedBody,
    commentId: race.delivery.commentId,
    action: 'edited',
  });
  const beforeDuplicate = requestCount;
  assert.equal(
    (
      await race.processor.process({
        tenantId: race.binding.tenantId,
        referenceId: duplicate.referenceId,
      })
    ).kind,
    'busy',
  );
  assert.equal(requestCount, beforeDuplicate);
  // An unrelated comment on the same issue is not subject to this delay.
  const independent = await fixture.seedDelivery({ binding: race.binding, body: editedBody });
  race.state.comments.push({
    id: independent.commentId,
    issue_url: `https://api.github.com/repos/${race.binding.owner}/${race.binding.repo}/issues/7`,
    user: { id: 123, login: 'fixture-author', type: 'User' },
    body: editedBody,
    performed_via_github_app: null,
  });
  assert.equal(
    (
      await race.processor.process({
        tenantId: race.binding.tenantId,
        referenceId: independent.referenceId,
      })
    ).ackable,
    true,
  );
  await new Promise((resolve) => setTimeout(resolve, 61_000));
  assert.equal(
    (
      await race.processor.process({
        tenantId: race.binding.tenantId,
        referenceId: edited.referenceId,
      })
    ).ackable,
    true,
  );
  passed.push('edited_comment_rate_race_and_independent_retry');

  for (const later of ['denied', 'unavailable']) {
    const authority = await scenario();
    let holdOld;
    const oldAdmitted = new Promise((resolve) => {
      holdOld = resolve;
    });
    let resumeOld;
    const oldGate = new Promise((resolve) => {
      resumeOld = resolve;
    });
    const delayedStore = {
      ...fixture.store,
      async authorizeReceipt(...args) {
        holdOld();
        await oldGate;
        return fixture.store.authorizeReceipt(...args);
      },
    };
    const oldProcessor = authority.makeProcessor(delayedStore);
    const oldWork = oldProcessor.process(authority.input);
    await deadline(oldAdmitted);
    const edited = `/write ${authority.draft.version} ${authority.draft.hash}`;
    authority.state.comments.find((comment) => comment.id === authority.delivery.commentId).body =
      edited;
    const newer = await fixture.seedDelivery({
      binding: authority.binding,
      commentId: authority.delivery.commentId,
      body: edited,
      action: 'edited',
    });
    authority.state.permission = later === 'denied' ? 'read' : 'write';
    authority.state.permissionUnavailable = later === 'unavailable';
    const next = await authority.processor.process({
      tenantId: authority.binding.tenantId,
      referenceId: newer.referenceId,
    });
    assert.equal(next.ackable, true);
    assert.equal(next.decision, later === 'denied' ? 'denied' : 'permission_unavailable');
    const afterLater = postCount;
    resumeOld();
    assert.equal((await deadline(oldWork)).ackable, false);
    assert.equal(postCount, afterLater, 'old command posted after a newer negative observation');
    authority.state.permissionUnavailable = false;
    authority.state.permission = 'write';
    const original = `/approve-plan ${authority.draft.version} ${authority.draft.hash}`;
    authority.state.comments.find((comment) => comment.id === authority.delivery.commentId).body =
      original;
    assert.equal((await authority.processor.process(authority.input)).ackable, true);
    const other = await fixture.seedDelivery({ binding: authority.binding, body: original });
    authority.state.comments.push({
      id: other.commentId,
      issue_url: `https://api.github.com/repos/${authority.binding.owner}/${authority.binding.repo}/issues/7`,
      user: { id: 123, login: 'fixture-author', type: 'User' },
      body: original,
      performed_via_github_app: null,
    });
    assert.equal(
      (
        await authority.processor.process({
          tenantId: authority.binding.tenantId,
          referenceId: other.referenceId,
        })
      ).ackable,
      true,
    );
    const revised = await authority.processor.putPreview({
      tenantId: authority.binding.tenantId,
      repositoryId: authority.binding.repositoryId,
      issueNumber: 7,
      previewText: preview('Another manual preview'),
    });
    const nextBody = `/approve-plan ${revised.version} ${revised.hash}`;
    authority.state.comments.find((comment) => comment.id === authority.delivery.commentId).body =
      nextBody;
    const nextCommand = await fixture.seedDelivery({
      binding: authority.binding,
      commentId: authority.delivery.commentId,
      body: nextBody,
      action: 'edited',
    });
    assert.equal(
      (
        await authority.processor.process({
          tenantId: authority.binding.tenantId,
          referenceId: nextCommand.referenceId,
        })
      ).ackable,
      true,
    );
    passed.push(`newer_${later}_supersedes_old_command`);
  }

  for (const later of ['denied', 'unavailable']) {
    const ordered = await scenario();
    const storedDraft = await fixture.store.getDraft({
      tenantId: ordered.binding.tenantId,
      repositoryId: ordered.binding.repositoryId,
      issueNumber: 7,
    });
    assert.ok(storedDraft);
    await fixture.recordDecision(fixture.decision(ordered.delivery, storedDraft));
    let oldAcquired;
    const oldHeld = new Promise((resolve) => {
      oldAcquired = resolve;
    });
    let resumeOld;
    const oldGate = new Promise((resolve) => {
      resumeOld = resolve;
    });
    const delayedStore = {
      ...fixture.store,
      async recordDecision(...args) {
        oldAcquired();
        await oldGate;
        return fixture.store.recordDecision(...args);
      },
    };
    const delayed = ordered.makeProcessor(delayedStore).process(ordered.input);
    await deadline(oldHeld);
    const editedBody = `/write ${ordered.draft.version} ${ordered.draft.hash}`;
    ordered.state.comments.find((c) => c.id === ordered.delivery.commentId).body = editedBody;
    const edit = await fixture.seedDelivery({
      binding: ordered.binding,
      commentId: ordered.delivery.commentId,
      body: editedBody,
      action: 'edited',
    });
    ordered.state.permission = later === 'denied' ? 'read' : 'write';
    ordered.state.permissionUnavailable = later === 'unavailable';
    const next = await ordered.processor.process({
      tenantId: ordered.binding.tenantId,
      referenceId: edit.referenceId,
    });
    assert.equal(next.ackable, true);
    assert.equal(next.decision, later === 'denied' ? 'denied' : 'permission_unavailable');
    const posts = postCount;
    resumeOld();
    assert.equal((await deadline(delayed)).ackable, false);
    assert.equal(postCount, posts);
    ordered.state.permissionUnavailable = false;
    ordered.state.permission = 'write';
    ordered.state.comments.find((c) => c.id === ordered.delivery.commentId).body =
      `/approve-plan ${ordered.draft.version} ${ordered.draft.hash}`;
    assert.equal((await ordered.processor.process(ordered.input)).ackable, true);
    passed.push(`acquired_old_allow_fenced_by_${later}`);
  }

  for (const kind of ['ignored', 'sender_mismatch']) {
    const edited = await scenario();
    let oldAdmitted;
    const oldHeld = new Promise((resolve) => {
      oldAdmitted = resolve;
    });
    let resume;
    const gate = new Promise((resolve) => {
      resume = resolve;
    });
    const heldStore = {
      ...fixture.store,
      async authorizeReceipt(...args) {
        oldAdmitted();
        await gate;
        return fixture.store.authorizeReceipt(...args);
      },
    };
    const old = edited.makeProcessor(heldStore).process(edited.input);
    await deadline(oldHeld);
    const body =
      kind === 'ignored'
        ? 'ordinary edited text'
        : `/write ${edited.draft.version} ${edited.draft.hash}`;
    edited.state.comments.find((c) => c.id === edited.delivery.commentId).body = body;
    const next = await fixture.seedDelivery({
      binding: edited.binding,
      commentId: edited.delivery.commentId,
      body,
      action: 'edited',
      ...(kind === 'sender_mismatch' ? { senderId: 999, authorId: 123 } : {}),
    });
    const result = await edited.processor.process({
      tenantId: edited.binding.tenantId,
      referenceId: next.referenceId,
    });
    assert.equal(result.ackable, kind === 'ignored');
    const posts = postCount;
    resume();
    assert.equal((await deadline(old)).ackable, false);
    assert.equal(postCount, posts);
    passed.push(`edited_${kind}_invalidates_old`);
  }

  const denied = await scenario();
  denied.state.permission = 'read';
  const deniedResult = await denied.processor.process(denied.input);
  assert.equal(deniedResult.ackable, true);
  assert.equal(deniedResult.decision, 'denied');
  const deniedAudit = await fixture.database.transaction(denied.binding.tenantId, (q) =>
    q.query(
      `SELECT actor_id::integer, command, requested_version, requested_hash,
              permission, permission_source, permission_checked_at, outcome
       FROM planner_attempts WHERE reference_id = $1`,
      [denied.delivery.referenceId],
    ),
  );
  assert.equal(deniedAudit.rows.length, 1);
  assert.deepEqual(
    { ...deniedAudit.rows[0], permission_checked_at: undefined },
    {
      actor_id: 123,
      command: 'approve_dry_run',
      requested_version: denied.draft.version,
      requested_hash: denied.draft.hash,
      permission: 'read',
      permission_source: 'github_live',
      permission_checked_at: undefined,
      outcome: 'denied',
    },
  );
  assert.ok(deniedAudit.rows[0].permission_checked_at instanceof Date);
  const deniedApprovals = await fixture.database.transaction(denied.binding.tenantId, (q) =>
    q.query(
      'SELECT count(*)::int AS count FROM planner_dry_run_authorizations WHERE session_id=$1',
      [denied.draft.sessionId],
    ),
  );
  assert.equal(deniedApprovals.rows[0].count, 0);
  passed.push('current_permission_denial');

  const stale = await scenario();
  await stale.processor.putPreview({
    tenantId: stale.binding.tenantId,
    repositoryId: stale.binding.repositoryId,
    issueNumber: 7,
    previewText: preview('A later synthetic version'),
  });
  assert.equal((await stale.processor.process(stale.input)).decision, 'stale');
  passed.push('stale_preview_denial');

  const otherTenant = await fixture.seedBinding();
  assert.equal(
    await fixture.store.loadDelivery({
      tenantId: otherTenant.tenantId,
      referenceId: first.delivery.referenceId,
    }),
    null,
  );
  const beforeAuthority = requestCount;
  assert.equal(
    (
      await first.processor.process({
        tenantId: randomUUID(),
        referenceId: first.delivery.referenceId,
      })
    ).ackable,
    false,
  );
  assert.equal(
    (await first.processor.process({ tenantId: first.binding.tenantId, referenceId: randomUUID() }))
      .ackable,
    false,
  );
  assert.equal(requestCount, beforeAuthority);
  passed.push('wrong_tenant_and_unknown_reference');

  const wrongApp = await scenario({ app: 'review' });
  assert.equal((await wrongApp.processor.process(wrongApp.input)).ackable, false);
  passed.push('wrong_app_namespace');

  const suspended = await scenario();
  await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('installations')} SET suspended_at=clock_timestamp() WHERE id=$1`,
    [suspended.binding.installationId],
  );
  const beforeSuspended = requestCount;
  assert.equal((await suspended.processor.process(suspended.input)).ackable, false);
  assert.equal(requestCount, beforeSuspended);
  passed.push('suspended_installation');

  const cancelled = await scenario();
  const held = new Promise((resolve) => {
    cancelled.state.markHeld = resolve;
  });
  cancelled.state.holdComment = cancelled.delivery.commentId;
  const controller = new globalThis.AbortController();
  const pending = cancelled.processor.process(cancelled.input, controller.signal);
  await deadline(held);
  const beforeCancelled = postCount;
  controller.abort();
  assert.equal((await deadline(pending)).ackable, false);
  assert.equal(postCount, beforeCancelled);
  cancelled.state.heldResponse?.destroy();
  passed.push('real_http_cancellation');
  assert.ifError(serverFault);
  process.stdout.write(
    JSON.stringify({ passed, liveGitHub: false, realPostgres: true, realHttp: true }) + '\n',
  );
} finally {
  await Promise.allSettled(processors.map((processor) => processor.close()));
  server.closeAllConnections();
  if (server.listening)
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  await fixture?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
}
