import { describe, expect, it } from 'vitest';
import { ROLE_KEYS, RoleKeySchema, type RoleKey } from '../src/roles.js';
import type { WorkflowDocument } from '../src/workflow-document.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';
import type { HumanGateSignal, HumanGateState } from '../src/workflow-human-gate.js';
import { replayHumanWorkflowGate } from '../src/workflow-human-replay.js';

const CONTENT_DIGEST = 'c'.repeat(64);
const START_AT = 1_000;
const TIMEOUT_MS = 100;
const DEADLINE = START_AT + TIMEOUT_MS;
const PRIMARY_RUN = 'run-primary';
const OTHER_RUN = 'run-other';
const NODE_ID = 'human-gate';

function buildDocument(requiredRole: RoleKey): WorkflowDocument {
  return {
    schemaVersion: 1,
    key: `human-gate-role-replay-${requiredRole.replaceAll('_', '-')}`,
    version: 1,
    nodes: [
      {
        id: 'start',
        type: 'trigger',
        dependsOn: [],
        config: { event: 'pull_request' },
      },
      {
        id: NODE_ID,
        type: 'human',
        dependsOn: ['start'],
        config: { requiredRole, timeoutMs: TIMEOUT_MS },
      },
      {
        id: 'finish',
        type: 'finish',
        dependsOn: [NODE_ID],
        config: {},
      },
    ],
  };
}

function buildReadyLedger(document: WorkflowDocument): WorkflowCompletionLedger {
  return {
    key: document.key,
    version: document.version,
    contentDigest: CONTENT_DIGEST,
    records: [{ nodeId: 'start', status: 'succeeded' }],
  };
}

function serialize<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function roleCheckSignal(
  runId: string,
  role: RoleKey,
  allowed: boolean,
  nodeId: string = NODE_ID,
): HumanGateSignal {
  return {
    runId,
    nodeId,
    roleCheck: { role, allowed },
  };
}

function otherRoleFor(index: number): RoleKey {
  return ROLE_KEYS[(index + 1) % ROLE_KEYS.length]!;
}

function replay(
  runId: string,
  document: WorkflowDocument,
  ledger: WorkflowCompletionLedger,
  observations: readonly { at: number; signal?: HumanGateSignal }[],
  priorState?: HumanGateState,
) {
  return replayHumanWorkflowGate({
    runId,
    document,
    contentDigest: CONTENT_DIGEST,
    ledger,
    nodeId: NODE_ID,
    observations,
    ...(priorState ? { priorState } : {}),
  });
}

describe('human gate role replay matrix', () => {
  it('covers every supported role key in the role schema', () => {
    expect(ROLE_KEYS.length).toBeGreaterThan(0);
    for (const role of ROLE_KEYS) {
      expect(RoleKeySchema.parse(role)).toBe(role);
    }
    expect(new Set(ROLE_KEYS).size).toBe(ROLE_KEYS.length);
  });

  for (const [index, requiredRole] of ROLE_KEYS.entries()) {
    const mismatchedRole = otherRoleFor(index);

    describe(`requiredRole: ${requiredRole}`, () => {
      it('stays pending across revoked, mismatched, and other-run observations before completing on a valid signal', () => {
        const document = buildDocument(requiredRole);
        const readyLedger = buildReadyLedger(document);

        const started = replay(PRIMARY_RUN, document, readyLedger, [{ at: START_AT }]);
        expect(started.state).toEqual({
          runId: PRIMARY_RUN,
          nodeId: NODE_ID,
          requiredRole,
          startedAt: START_AT,
          deadline: DEADLINE,
          status: 'pending',
        });
        expect(started.ledger).toEqual(readyLedger);
        expect(started.graph.ready).toEqual([NODE_ID]);
        expect(started.graph.waiting).toEqual(['finish']);
        expect(started.graph.prevented).toEqual([]);

        const afterStartState = serialize(started.state);
        const afterStartLedger = serialize(started.ledger);

        // Revoked observation for the required role.
        const revoked = replay(
          PRIMARY_RUN,
          document,
          afterStartLedger,
          [{ at: START_AT + 10, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, false) }],
          afterStartState,
        );
        expect(revoked.state).toEqual(afterStartState);
        expect(revoked.ledger).toEqual(readyLedger);
        expect(revoked.graph.ready).toEqual([NODE_ID]);
        expect(revoked.graph.waiting).toEqual(['finish']);
        expect(revoked.graph.prevented).toEqual([]);

        // Mismatched allowed role observation.
        const mismatched = replay(
          PRIMARY_RUN,
          document,
          serialize(revoked.ledger),
          [{ at: START_AT + 20, signal: roleCheckSignal(PRIMARY_RUN, mismatchedRole, true) }],
          serialize(revoked.state),
        );
        expect(mismatched.state).toEqual(afterStartState);
        expect(mismatched.ledger).toEqual(readyLedger);
        expect(mismatched.graph.ready).toEqual([NODE_ID]);
        expect(mismatched.graph.waiting).toEqual(['finish']);
        expect(mismatched.graph.prevented).toEqual([]);

        // Valid role signal targeting a different run with the same node ID.
        const otherRunSignal = roleCheckSignal(OTHER_RUN, requiredRole, true);
        const crossRun = replay(
          PRIMARY_RUN,
          document,
          serialize(mismatched.ledger),
          [{ at: START_AT + 30, signal: otherRunSignal }],
          serialize(mismatched.state),
        );
        expect(crossRun.state).toEqual(afterStartState);
        expect(crossRun.ledger).toEqual(readyLedger);
        expect(crossRun.graph.ready).toEqual([NODE_ID]);
        expect(crossRun.graph.waiting).toEqual(['finish']);
        expect(crossRun.graph.prevented).toEqual([]);

        // Later valid signal strictly before the original deadline completes the gate.
        const completed = replay(
          PRIMARY_RUN,
          document,
          serialize(crossRun.ledger),
          [{ at: DEADLINE - 1, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, true) }],
          serialize(crossRun.state),
        );
        expect(completed.state).toEqual({
          runId: PRIMARY_RUN,
          nodeId: NODE_ID,
          requiredRole,
          startedAt: START_AT,
          deadline: DEADLINE,
          status: 'completed',
        });
        expect(completed.ledger.records).toEqual([
          { nodeId: 'start', status: 'succeeded' },
          { nodeId: NODE_ID, status: 'succeeded' },
        ]);
        expect(completed.graph.completed).toEqual([NODE_ID, 'start']);
        expect(completed.graph.ready).toEqual(['finish']);
        expect(completed.graph.waiting).toEqual([]);
        expect(completed.graph.prevented).toEqual([]);

        // Successful completion remains terminal on redelivery.
        const savedState = serialize(completed.state);
        const savedLedger = serialize(completed.ledger);
        const redelivered = replay(
          PRIMARY_RUN,
          document,
          savedLedger,
          [
            { at: DEADLINE - 1, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, true) },
            { at: DEADLINE, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, false) },
            { at: DEADLINE + 1, signal: roleCheckSignal(PRIMARY_RUN, mismatchedRole, true) },
            { at: DEADLINE + 10, signal: otherRunSignal },
            { at: DEADLINE + 20 },
          ],
          savedState,
        );
        expect(redelivered).toEqual(completed);
      });

      it('isolates another concurrent run using the same node ID', () => {
        const document = buildDocument(requiredRole);
        const readyLedger = buildReadyLedger(document);

        const primaryStarted = replay(PRIMARY_RUN, document, readyLedger, [{ at: START_AT }]);
        const otherStarted = replay(OTHER_RUN, document, readyLedger, [{ at: START_AT + 5 }]);

        const otherValidSignal = roleCheckSignal(OTHER_RUN, requiredRole, true);

        // Sending the other run's valid signal to primary has no effect.
        const primaryAfterCross = replay(
          PRIMARY_RUN,
          document,
          serialize(primaryStarted.ledger),
          [{ at: START_AT + 25, signal: otherValidSignal }],
          serialize(primaryStarted.state),
        );
        expect(primaryAfterCross.state).toEqual(primaryStarted.state);
        expect(primaryAfterCross.ledger).toEqual(readyLedger);
        expect(primaryAfterCross.graph.ready).toEqual([NODE_ID]);
        expect(primaryAfterCross.graph.waiting).toEqual(['finish']);

        // The same signal legitimately completes the other run.
        const otherCompleted = replay(
          OTHER_RUN,
          document,
          serialize(otherStarted.ledger),
          [{ at: START_AT + 25, signal: otherValidSignal }],
          serialize(otherStarted.state),
        );
        expect(otherCompleted.state.status).toBe('completed');
        expect(otherCompleted.state.startedAt).toBe(START_AT + 5);
        expect(otherCompleted.state.deadline).toBe(DEADLINE + 5);
        expect(otherCompleted.graph.ready).toEqual(['finish']);
      });

      for (const [label, observedAt] of [
        ['at the exact deadline', DEADLINE],
        ['beyond the deadline', DEADLINE + 1],
      ] as const) {
        it(`times out when valid evidence arrives ${label} and remains terminal on redelivery`, () => {
          const document = buildDocument(requiredRole);
          const readyLedger = buildReadyLedger(document);

          const started = replay(PRIMARY_RUN, document, readyLedger, [{ at: START_AT }]);
          const deniedBeforeDeadline = replay(
            PRIMARY_RUN,
            document,
            serialize(started.ledger),
            [
              { at: START_AT + 15, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, false) },
              { at: START_AT + 25, signal: roleCheckSignal(PRIMARY_RUN, mismatchedRole, true) },
            ],
            serialize(started.state),
          );
          expect(deniedBeforeDeadline.state).toEqual({
            runId: PRIMARY_RUN,
            nodeId: NODE_ID,
            requiredRole,
            startedAt: START_AT,
            deadline: DEADLINE,
            status: 'pending',
          });
          expect(deniedBeforeDeadline.ledger).toEqual(readyLedger);

          const timedOut = replay(
            PRIMARY_RUN,
            document,
            serialize(deniedBeforeDeadline.ledger),
            [{ at: observedAt, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, true) }],
            serialize(deniedBeforeDeadline.state),
          );
          expect(timedOut.state).toEqual({
            runId: PRIMARY_RUN,
            nodeId: NODE_ID,
            requiredRole,
            startedAt: START_AT,
            deadline: DEADLINE,
            status: 'incomplete',
          });
          expect(timedOut.ledger.records).toEqual([
            { nodeId: 'start', status: 'succeeded' },
            { nodeId: NODE_ID, status: 'failed' },
          ]);
          expect(timedOut.graph.completed).toEqual([NODE_ID, 'start']);
          expect(timedOut.graph.ready).toEqual([]);
          expect(timedOut.graph.waiting).toEqual([]);
          expect(timedOut.graph.prevented).toEqual(['finish']);

          // Timeout remains terminal on redelivery of valid and invalid signals.
          const savedState = serialize(timedOut.state);
          const savedLedger = serialize(timedOut.ledger);
          const redelivered = replay(
            PRIMARY_RUN,
            document,
            savedLedger,
            [
              { at: observedAt, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, true) },
              { at: observedAt + 1, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, true) },
              { at: observedAt + 5, signal: roleCheckSignal(PRIMARY_RUN, requiredRole, false) },
              { at: observedAt + 10, signal: roleCheckSignal(PRIMARY_RUN, mismatchedRole, true) },
              { at: observedAt + 15, signal: roleCheckSignal(OTHER_RUN, requiredRole, true) },
              { at: observedAt + 20 },
            ],
            savedState,
          );
          expect(redelivered).toEqual(timedOut);
        });
      }
    });
  }
});
