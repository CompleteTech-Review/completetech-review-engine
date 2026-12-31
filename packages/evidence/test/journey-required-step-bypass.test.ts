import { describe, expect, it } from 'vitest';
import {
  compareJourneyRequiredStepBypass,
  type JourneyRequiredStepFlow,
} from '../src/journey-required-step-bypass.js';

const state = (id: string) => ({ id, source: { path: `journeys/${id}.ts`, line: 1 } });
const edge = (from: string, to: string, condition?: 'known' | 'unknown') => ({
  from,
  to,
  ...(condition ? { condition } : {}),
  source: { path: `journeys/${from}-${to}.ts`, line: 2 },
});
const flow = (
  edges: JourneyRequiredStepFlow['edges'],
  states = ['start', 'confirm', 'done'],
): JourneyRequiredStepFlow => ({
  id: 'checkout',
  status: 'complete',
  startStateId: 'start',
  states: states.map(state),
  edges,
});
const compare = (previous: JourneyRequiredStepFlow, head: JourneyRequiredStepFlow) =>
  compareJourneyRequiredStepBypass({
    previous: { flows: [previous] },
    head: { flows: [head] },
    requiredSteps: [{ flowId: 'checkout', stateId: 'confirm' }],
    terminals: [{ flowId: 'checkout', stateId: 'done' }],
  });

describe('journey required step bypass', () => {
  it('reports a newly reachable shortest shortcut while retaining the original route', () => {
    const previous = flow([edge('start', 'confirm'), edge('confirm', 'done')]);
    const head = flow([edge('start', 'confirm'), edge('confirm', 'done'), edge('start', 'done')]);
    expect(compare(previous, head).findings).toEqual([
      expect.objectContaining({
        flowId: 'checkout',
        requiredStepId: 'confirm',
        terminalStateId: 'done',
        classification: 'new-reachability',
        path: {
          stateIds: ['start', 'done'],
          transitions: [expect.objectContaining({ from: 'start', to: 'done' })],
        },
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('marks existing bypasses pre-existing and chooses shortest ties deterministically', () => {
    const edges = [
      edge('start', 'confirm'),
      edge('confirm', 'done'),
      edge('start', 'z'),
      edge('z', 'done'),
      edge('start', 'a'),
      edge('a', 'done'),
    ];
    const result = compare(
      flow(edges, ['start', 'confirm', 'done', 'z', 'a']),
      flow(edges, ['start', 'confirm', 'done', 'z', 'a']),
    );
    expect(result.findings[0]).toMatchObject({
      classification: 'pre-existing',
      path: { stateIds: ['start', 'a', 'done'] },
    });
  });

  it('supports cycles without enumerating paths', () => {
    const previous = flow([
      edge('start', 'confirm'),
      edge('confirm', 'done'),
      edge('start', 'loop'),
      edge('loop', 'loop'),
    ]);
    const head = flow(
      [...previous.edges, edge('loop', 'done')],
      ['start', 'confirm', 'done', 'loop'],
    );
    expect(compare(previous, head).findings[0]).toMatchObject({
      classification: 'new-reachability',
      path: { stateIds: ['start', 'loop', 'done'] },
    });
  });

  it('finds bypass after the required step is removed', () => {
    const previous = flow([edge('start', 'confirm'), edge('confirm', 'done')]);
    const head = flow([edge('start', 'done')], ['start', 'done']);
    expect(compare(previous, head).findings[0]).toMatchObject({
      requiredStepId: 'confirm',
      classification: 'new-reachability',
    });
  });

  it('does not report an unreachable terminal', () => {
    const previous = flow([edge('start', 'confirm')]);
    const head = flow([edge('start', 'confirm')]);
    expect(compare(previous, head).findings).toEqual([]);
  });

  it('rejects an undeclared start in either revision', () => {
    const valid = flow([edge('start', 'confirm'), edge('confirm', 'done')]);
    const invalid = { ...flow([edge('begin', 'done')]), startStateId: 'begin' };
    expect(() => compare(valid, invalid)).toThrow('invalid normalized input');
    expect(() => compare(invalid, valid)).toThrow('invalid normalized input');
    const missingStart: JourneyRequiredStepFlow = {
      id: valid.id,
      status: valid.status,
      states: valid.states,
      edges: valid.edges,
    };
    expect(compare(valid, missingStart).status).toBe('inconclusive');
  });

  it('marks incomplete flows and unknown conditions inconclusive', () => {
    const complete = flow([edge('start', 'done')]);
    expect(compare(complete, { ...complete, status: 'incomplete' })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(compare(complete, flow([edge('start', 'done', 'unknown')]))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('marks missing required steps or terminals for any required flow inconclusive', () => {
    const previous = flow([edge('start', 'confirm'), edge('confirm', 'done')]);
    const head = flow([...previous.edges, edge('start', 'done')]);
    const required = { flowId: 'checkout', stateId: 'confirm' };
    const terminal = { flowId: 'checkout', stateId: 'done' };
    const otherRequired = { flowId: 'other', stateId: 'confirm' };
    const otherFlow = { ...previous, id: 'other' };
    const revisions = {
      previous: { flows: [previous, otherFlow] },
      head: { flows: [head, otherFlow] },
    };
    for (const declarations of [
      { requiredSteps: [], terminals: [terminal] },
      { requiredSteps: [required], terminals: [] },
      { requiredSteps: [required], terminals: [{ flowId: 'other', stateId: 'done' }] },
      { requiredSteps: [required, otherRequired], terminals: [terminal] },
    ]) {
      expect(compareJourneyRequiredStepBypass({ ...revisions, ...declarations })).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
        findings: [],
      });
    }
  });
});
