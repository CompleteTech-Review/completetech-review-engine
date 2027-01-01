import { describe, expect, it } from 'vitest';
import {
  compareJourneyCancelPathLoss,
  type JourneyCancelFlow,
} from '../src/journey-cancel-path-loss.js';

const source = (id: string) => ({ path: `journeys/${id}.tsx`, line: 12 });
const state = (id: string) => ({ id, source: source(id) });
const edge = (
  from: string,
  to: string,
  action?: 'commit' | 'non_commit' | 'unknown',
  conditional?: boolean,
) => ({
  from,
  to,
  ...(action ? { action } : {}),
  ...(conditional ? { conditional } : {}),
  ...(action === 'commit' ? { source: source(`${from}-${to}-action`) } : {}),
});
const flow = (
  states: JourneyCancelFlow['states'],
  edges: JourneyCancelFlow['edges'],
  destinationStateIds: string[] = ['exit'],
): JourneyCancelFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'start',
  states,
  edges,
  cancellations: [{ stateId: 'form', destinationStateIds }],
});
const compare = (previous: JourneyCancelFlow, head: JourneyCancelFlow) =>
  compareJourneyCancelPathLoss({ previous: { flows: [previous] }, head: { flows: [head] } });

describe('journey cancel path loss', () => {
  it('reports an exit moved behind a commit after a reversible detour and cycle', () => {
    const states = ['start', 'form', 'detour', 'exit'].map(state);
    const previous = flow(states, [
      edge('start', 'form'),
      edge('form', 'detour'),
      edge('detour', 'form'),
      edge('form', 'exit'),
    ]);
    const head = flow(states, [
      edge('start', 'form'),
      edge('form', 'detour'),
      edge('detour', 'form'),
      edge('form', 'exit', 'commit'),
    ]);
    expect(compare(previous, head).findings).toEqual([
      {
        flowId: 'checkout',
        stateId: 'form',
        destinationStateId: 'exit',
        source: source('form'),
        destinationSource: source('exit'),
        commitRouteSources: [source('form-exit-action')],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report when another exit keeps a non-commit route', () => {
    const states = ['start', 'form', 'exit', 'other'].map(state);
    expect(
      compare(
        flow(states, [
          edge('start', 'form'),
          edge('form', 'exit'),
          edge('form', 'other'),
          edge('other', 'exit'),
        ]),
        flow(states, [
          edge('start', 'form'),
          edge('form', 'exit', 'commit'),
          edge('form', 'other'),
          edge('other', 'exit'),
        ]),
      ).findings,
    ).toEqual([]);
  });

  it('compares destinations independently and ignores an exit removed without a commit route', () => {
    const states = ['start', 'form', 'exit', 'other'].map(state);
    const previous = flow(
      states,
      [edge('start', 'form'), edge('form', 'exit'), edge('form', 'other')],
      ['exit', 'other'],
    );
    const head = flow(
      states,
      [edge('start', 'form'), edge('form', 'exit', 'commit')],
      ['exit', 'other'],
    );
    expect(
      compare(previous, head).findings.map(({ destinationStateId }) => destinationStateId),
    ).toEqual(['exit']);
  });

  it('includes conditional escape routes and ignores unreachable starts', () => {
    const states = ['start', 'form', 'exit'].map(state);
    const previous = flow(states, [edge('start', 'form'), edge('form', 'exit')]);
    const conditionalHead = flow(states, [
      edge('start', 'form'),
      edge('form', 'exit', 'commit', true),
    ]);
    expect(compare(previous, conditionalHead).findings).toHaveLength(1);
    const unreachable = flow(states, [edge('form', 'exit', 'commit')]);
    expect(compare(previous, unreachable).findings).toEqual([]);
  });

  it('ignores incomplete and ambiguous inventories and requires matching flow identities', () => {
    const states = ['start', 'form', 'exit'].map(state);
    const previous = flow(states, [edge('start', 'form'), edge('form', 'exit')]);
    const head = flow(states, [edge('start', 'form'), edge('form', 'exit', 'commit')]);
    expect(compare(previous, { ...head, status: 'incomplete' }).findings).toEqual([]);
    expect(compare(previous, { ...head, status: 'ambiguous' }).findings).toEqual([]);
    expect(compare(previous, { ...head, id: 'renamed' }).findings).toEqual([]);
  });
});
