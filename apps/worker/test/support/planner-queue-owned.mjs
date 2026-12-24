import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { stdout } from 'node:process';
import { openWorkflowHandoffStore } from '@ctr/db';
import { startPlannerFixture } from '../../../../packages/db/test/support/planner-fixture.ts';
import { createPlannerProcessor } from '../../../../packages/planner/src/index.ts';
import { createPlannerQueueDispatch } from '../../src/planner-queue-dispatch.ts';
import { createQueueOrchestrator } from '../../src/queue-orchestrator.ts';

const fixture = await startPlannerFixture();
let server;
let dispatch;
let processor;
try {
  const binding = await fixture.seedBinding();
  processor = createPlannerProcessor({
    allowedTenants: [binding.tenantId],
    store: fixture.store,
    plannerWrites: false,
  });
  const draft = await processor.putPreview({
    tenantId: binding.tenantId,
    repositoryId: binding.repositoryId,
    issueNumber: 7,
    previewText: JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: 'Synthetic',
      requirements: [
        { key: 'REQ-01', statement: 'Plan fixture', source: 'Fixture', status: 'proposed' },
      ],
      items: [{ key: 'TASK-01', title: 'Fixture', body: '', requirements: ['REQ-01'] }],
      assumptions: [],
      openQuestions: [],
    }),
  });
  const body = `/approve-plan ${draft.version} ${draft.hash}`;
  const delivery = await fixture.seedDelivery({ binding, body, queued: false });
  const comments = new Map([
    [
      delivery.commentId,
      {
        id: delivery.commentId,
        issueNumber: 7,
        actorId: 123,
        actorLogin: 'fixture-author',
        actorType: 'User',
        appId: null,
        body,
      },
    ],
  ]);
  const calls = [];
  let permission = 'write';
  let failReads = false;
  let nextId = 20001;
  server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      let input = '';
      for await (const chunk of req) input += chunk;
      const request = JSON.parse(input);
      assert.deepEqual(request.binding, {
        app: 'planner',
        appId: binding.githubAppId,
        installationId: binding.githubInstallationId,
        repositoryId: binding.githubRepositoryId,
        owner: binding.owner,
        repo: binding.repo,
      });
      calls.push(req.url);
      if (failReads) throw new Error('Synthetic read unavailable');
      let result;
      switch (req.url) {
        case '/get-comment':
          result = comments.get(request.id);
          break;
        case '/get-issue':
          result = { id: 5007, number: 7, authorId: 123, title: 'Fixture', body: '' };
          break;
        case '/get-permission':
          result = { actorId: 123, permission, checkedAt: new Date().toISOString() };
          break;
        case '/list-comments':
          result = [...comments.values()];
          break;
        case '/create-comment': {
          result = {
            id: nextId++,
            issueNumber: 7,
            actorId: 321,
            actorLogin: 'fixture[bot]',
            actorType: 'Bot',
            appId: binding.githubAppId,
            body: request.body,
          };
          comments.set(result.id, result);
          break;
        }
        default:
          throw new Error('Unexpected route');
      }
      assert.ok(result);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/`;
  let route = { tenantId: binding.tenantId, app: 'planner' };
  const routing = { resolve: async () => route, close: async () => {} };
  dispatch = createPlannerQueueDispatch({
    tenantId: binding.tenantId,
    database: fixture.database,
    routing,
    endpoint,
  });
  let deletes = 0;
  const delays = [];
  const queue = {
    delete: async () => {
      deletes++;
    },
    changeVisibility: async (receipt, seconds) => {
      delays.push([receipt, seconds]);
    },
    receive: async () => ({ deliveries: [], rejected: [] }),
  };
  const store = openWorkflowHandoffStore(fixture.database, routing, {
    tenantId: binding.tenantId,
    deferPendingPlanner: true,
  });
  const consumer = createQueueOrchestrator({
    tenantId: binding.tenantId,
    topology: { namespace: 'fixture', orchestratorQueue: 'one', agentQueue: 'two' },
    queue,
    store,
    admission: {},
    temporal: {},
    planner: dispatch,
  });
  const message = {
    reference: { version: 1, id: delivery.referenceId },
    receipt: 'fixture-receipt',
  };
  // A queue send may become visible before the durable confirmation commits.
  assert.deepEqual(await consumer.process(message), {
    kind: 'deferred',
    reason: 'ingress_confirmation_pending',
  });
  assert.deepEqual(delays, [['fixture-receipt', 5]]);
  assert.equal(deletes, 0);
  assert.equal(calls.length, 0);
  const confirmation = await fixture.postgres.admin.query(
    `UPDATE ${fixture.table('webhook_outbox')} SET state='queued', queued_at=now()
      WHERE id=$1 AND tenant_id=$2 AND state='pending'`,
    [delivery.referenceId, binding.tenantId],
  );
  assert.equal(confirmation.rowCount, 1);
  assert.deepEqual(await consumer.process(message), { kind: 'planner_handled' });
  assert.equal(deletes, 1);
  assert.match(comments.get(20001).body, /Dry-run authorization recorded/);
  assert.equal(calls.filter((x) => x === '/create-comment').length, 1);
  assert.deepEqual(await consumer.process(message), { kind: 'planner_handled' });
  assert.equal(deletes, 2);
  assert.equal(calls.filter((x) => x === '/create-comment').length, 1);
  const writeBody = `/write ${draft.version} ${draft.hash}`;
  const writeDelivery = await fixture.seedDelivery({ binding, body: writeBody });
  comments.set(writeDelivery.commentId, {
    id: writeDelivery.commentId,
    issueNumber: 7,
    actorId: 123,
    actorLogin: 'fixture-author',
    actorType: 'User',
    appId: null,
    body: writeBody,
  });
  const writeMessage = { ...message, reference: { version: 1, id: writeDelivery.referenceId } };
  assert.deepEqual(await consumer.process(writeMessage), { kind: 'planner_handled' });
  assert.match(comments.get(20002).body, /Dry run only/);
  assert.equal(deletes, 3);
  permission = 'read';
  const denied = await fixture.seedDelivery({ binding, body });
  comments.set(denied.commentId, {
    id: denied.commentId,
    issueNumber: 7,
    actorId: 123,
    actorLogin: 'fixture-author',
    actorType: 'User',
    appId: null,
    body,
  });
  assert.deepEqual(
    await consumer.process({ ...message, reference: { version: 1, id: denied.referenceId } }),
    { kind: 'planner_handled' },
  );
  assert.match(comments.get(20003).body, /authorization denied/);
  assert.equal(deletes, 4);
  failReads = true;
  const unavailable = await fixture.seedDelivery({ binding, body });
  comments.set(unavailable.commentId, {
    id: unavailable.commentId,
    issueNumber: 7,
    actorId: 123,
    actorLogin: 'fixture-author',
    actorType: 'User',
    appId: null,
    body,
  });
  assert.equal(
    (await consumer.process({ ...message, reference: { version: 1, id: unavailable.referenceId } }))
      .kind,
    'unavailable',
  );
  assert.equal(deletes, 4);
  failReads = false;
  const before = calls.length;
  route = { tenantId: '00000000-0000-4000-8000-000000000001', app: 'planner' };
  assert.equal((await consumer.process(message)).kind, 'unavailable');
  route = { tenantId: binding.tenantId, app: 'review' };
  assert.equal((await consumer.process(message)).kind, 'unavailable');
  assert.equal(calls.length, before);
  assert.equal(deletes, 4);
  assert.ok(
    calls.every((path) =>
      [
        '/get-comment',
        '/get-issue',
        '/get-permission',
        '/list-comments',
        '/create-comment',
      ].includes(path),
    ),
  );
  stdout.write(
    JSON.stringify({
      postgres: true,
      loopback: true,
      routing: 'fixture',
      creates: 3,
      acknowledgements: 4,
    }),
  );
} finally {
  await dispatch?.close();
  await processor?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  await fixture.close();
}
