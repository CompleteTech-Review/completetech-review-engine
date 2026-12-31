import { describe, expect, it } from 'vitest';
import {
  JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION,
  detectJourneySuccessWithoutFeedback,
  type JourneySuccessFlow,
} from '../src/journey-success-without-feedback.js';

const src = { path: 'src/checkout/submit.ts', line: 12 };
const submission = {
  from: 'form',
  to: 'pending',
  actionId: 'submit',
  kind: 'submission' as const,
  condition: 'unconditional' as const,
  source: src,
};
const edge = (from: string, to: string) => ({
  from,
  to,
  actionId: 'submit',
  kind: 'transition' as const,
  condition: 'unconditional' as const,
});
const flow = (
  edges: JourneySuccessFlow['edges'],
  feedback: JourneySuccessFlow['feedback'],
  successes: string[],
  complete = true,
): JourneySuccessFlow => ({
  complete,
  nodes: ['form', 'pending', 'ack', 'branch', 'left', 'right', 'done', 'ok', 'loop'],
  edges: [submission, ...edges],
  feedback,
  successfulDestinations: successes,
});
const feedback = (nodeId: string, actionId = 'submit') => ({ nodeId, actionId });
const compare = (baseline: JourneySuccessFlow, current: JourneySuccessFlow) =>
  detectJourneySuccessWithoutFeedback({ baseline, current });

describe('journey success without feedback', () => {
  it('returns the deterministic shortest path when a retained submission gains an unacknowledged success route', () => {
    const before = flow([edge('pending', 'ack'), edge('ack', 'done')], [feedback('ack')], ['done']);
    const after = flow(
      [edge('pending', 'ack'), edge('ack', 'done'), edge('pending', 'ok')],
      [feedback('ack')],
      ['done', 'ok'],
    );
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      findings: [
        {
          code: 'success-without-feedback',
          actionId: 'submit',
          submission: src,
          path: ['pending', 'ok'],
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('does not count feedback tied to another action', () => {
    const baseline = flow(
      [edge('pending', 'ack'), edge('ack', 'done')],
      [feedback('ack')],
      ['done'],
    );
    const current = flow(
      [edge('pending', 'ack'), edge('ack', 'done')],
      [feedback('ack', 'save')],
      ['done'],
    );
    expect(compare(baseline, current).findings[0]?.path).toEqual(['pending', 'ack', 'done']);
  });

  it('finds an unacknowledged route through reconvergent branches', () => {
    const before = flow([edge('pending', 'ack'), edge('ack', 'done')], [feedback('ack')], ['done']);
    const after = flow(
      [
        edge('pending', 'branch'),
        edge('branch', 'left'),
        edge('branch', 'right'),
        edge('left', 'done'),
        edge('right', 'done'),
      ],
      [feedback('left')],
      ['done'],
    );
    expect(compare(before, after).findings[0]?.path).toEqual([
      'pending',
      'branch',
      'right',
      'done',
    ]);
  });

  it('terminates on feedback loops and does not treat a loop as success', () => {
    const before = flow([edge('pending', 'ack'), edge('ack', 'done')], [feedback('ack')], ['done']);
    const after = flow(
      [edge('pending', 'loop'), edge('loop', 'loop'), edge('loop', 'ok')],
      [feedback('ack')],
      ['ok'],
    );
    expect(compare(before, after).findings[0]?.path).toEqual(['pending', 'loop', 'ok']);
  });

  it('does not report a route when the submission cannot reach success', () => {
    const before = flow([edge('pending', 'ack'), edge('ack', 'done')], [feedback('ack')], ['done']);
    const current = flow([edge('pending', 'loop'), edge('loop', 'loop')], [], ['done']);
    expect(compare(before, current).findings).toEqual([]);
  });

  it('marks conditional or incomplete evidence inconclusive', () => {
    const base = flow([edge('pending', 'ack'), edge('ack', 'done')], [feedback('ack')], ['done']);
    const conditional = flow(
      [{ ...edge('pending', 'ok'), condition: 'conditional' }],
      [feedback('ack')],
      ['ok'],
    );
    expect(compare(base, conditional)).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [{ reason: 'incomplete-or-conditional-evidence' }],
    });
    expect(compare({ ...base, complete: false }, base).status).toBe('inconclusive');
  });

  it('is invariant to input permutations and handles exact documented bounds', () => {
    const baseline = flow(
      [edge('pending', 'ack'), edge('ack', 'done')],
      [feedback('ack')],
      ['done'],
    );
    const current = flow(
      [edge('pending', 'ack'), edge('ack', 'done'), edge('pending', 'ok')],
      [feedback('ack')],
      ['done', 'ok'],
    );
    const reversed = {
      ...current,
      nodes: [...current.nodes].reverse(),
      edges: [...current.edges].reverse(),
      feedback: [...current.feedback].reverse(),
      successfulDestinations: [...current.successfulDestinations].reverse(),
    };
    expect(compare(baseline, current)).toEqual(
      compare({ ...baseline, edges: [...baseline.edges].reverse() }, reversed),
    );
    const atLimit: JourneySuccessFlow = {
      complete: true,
      nodes: Array.from({ length: 5000 }, (_, i) => `n${i}`),
      edges: [],
      feedback: [],
      successfulDestinations: [],
    };
    expect(() =>
      detectJourneySuccessWithoutFeedback({ baseline: atLimit, current: atLimit }),
    ).not.toThrow();
    expect(() =>
      detectJourneySuccessWithoutFeedback({
        baseline: { ...atLimit, nodes: [...atLimit.nodes, 'overflow'] },
        current: atLimit,
      }),
    ).toThrow('invalid or oversized input');
  });

  it('rejects malformed identities, duplicate edges, invalid source coordinates, and oversized edges', () => {
    const valid = flow([edge('pending', 'ack'), edge('ack', 'done')], [feedback('ack')], ['done']);
    expect(() => compare(valid, { ...valid, nodes: ['form', 'pending', 'pending'] })).toThrow(
      'invalid journey success flow',
    );
    expect(() => compare(valid, { ...valid, edges: [...valid.edges, valid.edges[1]!] })).toThrow(
      'invalid journey success flow',
    );
    expect(() =>
      compare(valid, { ...valid, edges: [{ ...submission, source: { path: '../x', line: 1 } }] }),
    ).toThrow('invalid journey success flow');
    expect(() =>
      compare(valid, {
        ...valid,
        edges: Array.from({ length: 10001 }, () => edge('pending', 'done')),
      }),
    ).toThrow('invalid or oversized input');
  });
});
