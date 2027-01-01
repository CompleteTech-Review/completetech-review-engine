import { describe, expect, it } from 'vitest';
import {
  compareJourneyCancelPendingWork,
  type JourneyCancelPendingWorkAttempt,
  type JourneyCancelPendingWorkFlow,
  type JourneyCancelPendingWorkTransition,
} from '../src/journey-cancel-pending-work.js';

const attempt = (
  operationId = 'save',
  attemptId = 'attempt-1',
): JourneyCancelPendingWorkAttempt => ({
  operationId,
  attemptId,
  startStateId: 'working',
  cancellationStateId: 'cancelled',
  completionStateId: 'success',
  resetStateId: 'idle',
});
const edge = (
  from: string,
  to: string,
  kind: JourneyCancelPendingWorkTransition['kind'],
  operationId?: string,
  attemptId?: string,
): JourneyCancelPendingWorkTransition => ({
  from,
  to,
  kind,
  ...(operationId ? { operationId } : {}),
  ...(attemptId ? { attemptId } : {}),
  source: { path: `journeys/${from}-${to}.ts`, line: 2 },
});
const flow = (
  transitions: JourneyCancelPendingWorkFlow['transitions'],
  attempts = [attempt()],
  extraStates: string[] = [],
): JourneyCancelPendingWorkFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'entry',
  states: ['entry', 'working', 'cancelled', 'idle', 'success', ...extraStates].map((id) => ({
    id,
    source: { path: `journeys/${id}.ts`, line: 1 },
  })),
  transitions,
  attempts,
});
const base = () =>
  flow([
    edge('entry', 'working', 'start', 'save', 'attempt-1'),
    edge('working', 'cancelled', 'cancel', 'save', 'attempt-1'),
  ]);
const compare = (previous: JourneyCancelPendingWorkFlow, head: JourneyCancelPendingWorkFlow) =>
  compareJourneyCancelPendingWork({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey cancel pending work', () => {
  it('reports a newly reachable same-attempt completion after reset with a deterministic sourced path', () => {
    const previous = base();
    const head = flow([
      ...previous.transitions,
      edge('cancelled', 'idle', 'reset', 'save', 'attempt-1'),
      edge('idle', 'success', 'complete', 'save', 'attempt-1'),
    ]);
    expect(compare(previous, head).findings).toEqual([
      expect.objectContaining({
        flowId: 'checkout',
        operationId: 'save',
        attemptId: 'attempt-1',
        classification: 'new-reachability',
        path: {
          stateIds: ['entry', 'working', 'cancelled', 'idle', 'success'],
          transitions: expect.arrayContaining([
            expect.objectContaining({ source: { path: 'journeys/idle-success.ts', line: 2 } }),
          ]),
        },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('ignores a late completion bound to a different attempt', () => {
    const previous = base();
    const head = flow([
      ...previous.transitions,
      edge('cancelled', 'idle', 'reset', 'save', 'attempt-1'),
      edge('idle', 'success', 'complete', 'save', 'attempt-2'),
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('does not treat a fresh attempt as stale work from the cancelled attempt', () => {
    const previous = base();
    const fresh = attempt('save', 'attempt-2');
    const head = flow(
      [
        ...previous.transitions,
        edge('cancelled', 'idle', 'reset', 'save', 'attempt-1'),
        edge('entry', 'working', 'start', 'save', 'attempt-2'),
        edge('working', 'success', 'complete', 'save', 'attempt-2'),
      ],
      [attempt(), fresh],
    );
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('keeps operations distinct when they share the same screen states', () => {
    const second = attempt('refresh', 'attempt-1');
    const previous = flow(
      [
        ...base().transitions,
        edge('entry', 'working', 'start', 'refresh', 'attempt-1'),
        edge('working', 'cancelled', 'cancel', 'refresh', 'attempt-1'),
      ],
      [attempt(), second],
    );
    const head = flow(
      [
        ...previous.transitions,
        edge('cancelled', 'idle', 'reset', 'refresh', 'attempt-1'),
        edge('idle', 'success', 'complete', 'refresh', 'attempt-1'),
      ],
      [attempt(), second],
    );
    expect(compare(previous, head).findings).toMatchObject([
      { operationId: 'refresh', classification: 'new-reachability' },
    ]);
  });

  it('terminates on loops and still returns the shortest witness', () => {
    const previous = base();
    const head = flow([
      ...previous.transitions,
      edge('working', 'working', 'navigate'),
      edge('cancelled', 'idle', 'reset', 'save', 'attempt-1'),
      edge('idle', 'idle', 'navigate'),
      edge('idle', 'success', 'complete', 'save', 'attempt-1'),
    ]);
    expect(compare(previous, head).findings[0]?.path.stateIds).toEqual([
      'entry',
      'working',
      'cancelled',
      'idle',
      'success',
    ]);
  });

  it('marks an unspecified attempt binding inconclusive', () => {
    const previous = base();
    const head = flow([
      ...previous.transitions,
      edge('cancelled', 'idle', 'reset', 'save'),
      edge('idle', 'success', 'complete', 'save', 'attempt-1'),
    ]);
    expect(compare(previous, head)).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
