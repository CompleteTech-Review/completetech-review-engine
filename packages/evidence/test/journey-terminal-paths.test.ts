import { describe, expect, it } from 'vitest';
import {
  compareJourneyTerminalPaths,
  type JourneyTerminalFlow,
} from '../src/journey-terminal-paths.js';

const state = (id: string, terminal?: 'success' | 'excluded') => ({
  id,
  ...(terminal ? { terminal } : {}),
  source: { path: `journeys/${id}.ts`, line: 7 },
});
const flow = (
  states: JourneyTerminalFlow['states'],
  edges: JourneyTerminalFlow['edges'],
): JourneyTerminalFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'start',
  states,
  edges,
});
const compare = (previous: JourneyTerminalFlow, head: JourneyTerminalFlow) =>
  compareJourneyTerminalPaths({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey terminal paths', () => {
  it('reports a reachable retry loop after its only exit to success is lost', () => {
    const states = [state('start'), state('retry'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'retry' },
      { from: 'retry', to: 'retry' },
      { from: 'retry', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'retry' },
      { from: 'retry', to: 'retry' },
    ]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        stateId: 'retry',
        source: { path: 'journeys/retry.ts', line: 7 },
        evidenceLevel: 'model_inferred',
      },
      {
        flowId: 'checkout',
        stateId: 'start',
        source: { path: 'journeys/start.ts', line: 7 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a cycle that retains an exit or strand a separate successful path', () => {
    const states = [state('start'), state('cycle'), state('other'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'cycle' },
      { from: 'start', to: 'other' },
      { from: 'cycle', to: 'cycle' },
      { from: 'cycle', to: 'done' },
      { from: 'other', to: 'done' },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'cycle' },
      { from: 'start', to: 'other' },
      { from: 'cycle', to: 'cycle' },
      { from: 'cycle', to: 'done' },
      { from: 'other', to: 'done' },
    ]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('treats excluded terminals as non-success and conditional edges as possible paths', () => {
    const states = [
      state('start'),
      state('choice'),
      state('cancel', 'excluded'),
      state('done', 'success'),
    ];
    const previous = flow(states, [
      { from: 'start', to: 'choice' },
      { from: 'choice', to: 'cancel' },
      { from: 'choice', to: 'done', conditional: true },
    ]);
    const head = flow(states, [
      { from: 'start', to: 'choice' },
      { from: 'choice', to: 'cancel' },
    ]);
    expect(compare(previous, head).findings.map(({ stateId }) => stateId)).toEqual([
      'choice',
      'start',
    ]);
  });

  it('ignores dangling edges and leaves incomplete or ambiguous flows inconclusive', () => {
    const states = [state('start'), state('done', 'success')];
    const previous = flow(states, [{ from: 'start', to: 'done' }]);
    const dangling = flow(states, [{ from: 'start', to: 'missing' }]);
    expect(compare(previous, dangling).findings.map(({ stateId }) => stateId)).toEqual(['start']);
    expect(compare(previous, { ...dangling, status: 'incomplete' }).findings).toEqual([]);
    expect(compare(previous, { ...dangling, status: 'ambiguous' }).findings).toEqual([]);
  });

  it('compares only matching journey and state identities and sorts findings stably', () => {
    const states = [state('start'), state('retry'), state('done', 'success')];
    const previous = flow(states, [
      { from: 'start', to: 'retry' },
      { from: 'retry', to: 'done' },
    ]);
    const head = flow(states, [{ from: 'start', to: 'retry' }]);
    const renamed = { ...head, id: 'different-flow' };
    expect(compare(previous, renamed).findings).toEqual([]);
    const ordered = compareJourneyTerminalPaths({
      previous: {
        flows: [
          { ...previous, id: 'a' },
          { ...previous, id: 'b' },
        ],
      },
      head: {
        flows: [
          { ...head, id: 'b' },
          { ...head, id: 'a' },
        ],
      },
    });
    expect(ordered.findings.map(({ flowId, stateId }) => `${flowId}:${stateId}`)).toEqual([
      'a:retry',
      'a:start',
      'b:retry',
      'b:start',
    ]);
  });
});
