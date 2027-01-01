import { describe, expect, it } from 'vitest';
import {
  compareJourneyTerminalReentry,
  type JourneyTerminalReentryEdge,
  type JourneyTerminalReentryFlow,
} from '../src/journey-terminal-reentry.js';

const edge = (
  id: string,
  from: string,
  to: string,
  actionId = id,
  operationId = 'op',
  status: JourneyTerminalReentryEdge['status'] = 'completed',
  newSession = false,
  submission = actionId === 'submit',
): JourneyTerminalReentryEdge => ({
  id,
  from,
  to,
  actionId,
  operationId,
  status,
  submission,
  ...(newSession ? { newSession: true } : {}),
});
const flow = (edges: JourneyTerminalReentryFlow['edges']): JourneyTerminalReentryFlow => ({
  id: 'checkout',
  status: 'complete',
  states: [...new Set(edges.flatMap(({ from, to }) => [from, to]))].map((id) => ({ id })),
  edges,
});
const compare = (previous: JourneyTerminalReentryFlow, head: JourneyTerminalReentryFlow) =>
  compareJourneyTerminalReentry({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey terminal reentry', () => {
  it('finds the shortest deterministic route through back navigation to the same submit action', () => {
    const previous = flow([edge('submit', 'form', 'done', 'submit')]);
    const head = flow([
      edge('submit', 'form', 'done', 'submit'),
      edge('back-z', 'done', 'form-z', 'back'),
      edge('back-a', 'done', 'form-a', 'back'),
      edge('continue-z', 'form-z', 'done-z', 'continue'),
      edge('continue-a', 'form-a', 'done-a', 'continue'),
      edge('repeat-z', 'done-z', 'done-z2', 'submit'),
      edge('repeat-a', 'done-a', 'done-a2', 'submit'),
    ]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        submissionEdgeId: 'submit',
        operationId: 'op',
        actionId: 'submit',
        witness: ['submit', 'back-a', 'continue-a', 'repeat-a'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('stops at declared new sessions, but finds a repeat on another unreset branch', () => {
    const previous = flow([edge('submit', 'form', 'done', 'submit')]);
    const head = flow([
      edge('submit', 'form', 'done', 'submit'),
      edge('reset', 'done', 'fresh', 'start', 'op', 'completed', true),
      edge('reset-repeat', 'fresh', 'fresh-done', 'submit'),
      edge('back', 'done', 'form2', 'back'),
      edge('repeat', 'form2', 'done2', 'submit'),
    ]);
    expect(compare(previous, head).findings[0]?.witness).toEqual(['submit', 'back', 'repeat']);
  });

  it('handles cycles and separates unrelated operations with identical action labels', () => {
    const previous = flow([
      edge('submit-a', 'a', 'done-a', 'submit', 'operation-a'),
      edge('submit-b', 'b', 'done-b', 'submit', 'operation-b'),
    ]);
    const head = flow([
      ...previous.edges,
      edge('cycle-1', 'done-a', 'loop', 'back', 'operation-a'),
      edge('cycle-2', 'loop', 'done-a', 'again', 'operation-a'),
      edge('repeat-a', 'loop', 'done-a2', 'submit', 'operation-a'),
      edge('repeat-b', 'done-b', 'done-b2', 'submit', 'operation-b'),
    ]);
    expect(
      compare(previous, head).findings.map(({ operationId, witness }) => [operationId, witness]),
    ).toEqual([
      ['operation-a', ['submit-a', 'cycle-1', 'repeat-a']],
      ['operation-b', ['submit-b', 'repeat-b']],
    ]);
  });

  it('does not treat a pending submission as a completion or repeat', () => {
    const previous = flow([edge('submit', 'form', 'done', 'submit')]);
    const head = flow([
      edge('submit', 'form', 'done', 'submit'),
      edge('pending', 'done', 'pending-state', 'submit', 'op', 'pending'),
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('reports only newly introduced reentry and skips incomplete inventories', () => {
    const previous = flow([
      edge('submit', 'form', 'done', 'submit'),
      edge('repeat', 'done', 'done-again', 'submit'),
    ]);
    const head = flow(previous.edges);
    expect(compare(previous, head).findings).toEqual([]);
    expect(compare(previous, { ...head, status: 'incomplete' }).findings).toEqual([]);
    expect(compare(previous, { ...head, status: 'ambiguous' }).findings).toEqual([]);
  });
});
