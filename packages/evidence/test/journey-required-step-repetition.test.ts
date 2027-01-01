import { describe, expect, it } from 'vitest';
import {
  compareJourneyRequiredStepRepetition,
  type JourneyRequiredStepRepetitionFlow,
} from '../src/journey-required-step-repetition.js';

const state = (id: string) => ({ id, source: { path: `journeys/${id}.ts`, line: 1 } });
const edge = (from: string, to: string, condition?: 'known' | 'unknown') => ({
  from,
  to,
  ...(condition ? { condition } : {}),
  source: { path: `journeys/${from}-${to}.ts`, line: 2 },
});
const flow = (
  edges: JourneyRequiredStepRepetitionFlow['edges'],
  states: readonly string[],
  options: Partial<Pick<JourneyRequiredStepRepetitionFlow, 'id' | 'status' | 'startStateId'>> = {},
): JourneyRequiredStepRepetitionFlow => ({
  id: options.id ?? 'checkout',
  status: options.status ?? 'complete',
  startStateId: options.startStateId ?? 'start',
  states: states.map(state),
  edges,
});
const compare = (
  previous: JourneyRequiredStepRepetitionFlow,
  head: JourneyRequiredStepRepetitionFlow,
  stepStateIds: readonly string[] = ['verify'],
  successStateId = 'done',
  maxTraversalSteps?: number,
) =>
  compareJourneyRequiredStepRepetition({
    previous: { flows: [previous] },
    head: { flows: [head] },
    requiredSteps: [{ flowId: previous.id, stepId: 'identity-check', stateIds: stepStateIds }],
    successStates: [{ flowId: previous.id, stateId: successStateId }],
    ...(maxTraversalSteps !== undefined ? { maxTraversalSteps } : {}),
  });

describe('journey required step repetition', () => {
  it('reports a new mandatory return visit with a deterministic witness', () => {
    const previous = flow(
      [edge('start', 'verify'), edge('verify', 'done')],
      ['start', 'verify', 'done'],
    );
    const forcedHead = flow(
      [
        edge('start', 'verify'),
        edge('verify', 'review'),
        edge('review', 'verify_final'),
        edge('verify_final', 'done'),
      ],
      ['start', 'verify', 'review', 'verify_final', 'done'],
    );
    const result = compare(previous, forcedHead, ['verify', 'verify_final']);
    expect(result).toEqual({
      version: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
      findings: [
        {
          flowId: 'checkout',
          stepId: 'identity-check',
          successStateId: 'done',
          previousMinEntries: 1,
          headMinEntries: 2,
          witness: {
            stateIds: ['start', 'verify', 'review', 'verify_final', 'done'],
            entryStateIds: ['verify', 'verify_final'],
            transitions: [
              {
                from: 'start',
                to: 'verify',
                entersStep: true,
                source: { path: 'journeys/start-verify.ts', line: 2 },
              },
              {
                from: 'verify',
                to: 'review',
                entersStep: false,
                source: { path: 'journeys/verify-review.ts', line: 2 },
              },
              {
                from: 'review',
                to: 'verify_final',
                entersStep: true,
                source: { path: 'journeys/review-verify_final.ts', line: 2 },
              },
              {
                from: 'verify_final',
                to: 'done',
                entersStep: false,
                source: { path: 'journeys/verify_final-done.ts', line: 2 },
              },
            ],
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores a retry loop when a direct exit remains available', () => {
    const previous = flow(
      [edge('start', 'verify'), edge('verify', 'done')],
      ['start', 'verify', 'done'],
    );
    const head = flow(
      [
        edge('start', 'verify'),
        edge('verify', 'retry'),
        edge('retry', 'verify'),
        edge('verify', 'done'),
      ],
      ['start', 'verify', 'retry', 'done'],
    );
    expect(compare(previous, head)).toMatchObject({
      status: 'complete',
      findings: [],
    });
  });

  it('treats multiple internal states as one step and counts initial entry', () => {
    const stepStates = ['cart', 'payment', 'confirm'];
    const previous = flow(
      [edge('cart', 'payment'), edge('payment', 'confirm'), edge('confirm', 'done')],
      ['cart', 'payment', 'confirm', 'done'],
      { startStateId: 'cart' },
    );
    // Still inside the same step: min entries stays 1.
    expect(compare(previous, previous, stepStates)).toMatchObject({
      status: 'complete',
      findings: [],
    });
    // Leaving to external 3DS check and returning to confirm forces a second entry (1 -> 2).
    const head = flow(
      [
        edge('cart', 'payment'),
        edge('payment', 'challenge'),
        edge('challenge', 'confirm'),
        edge('confirm', 'done'),
      ],
      ['cart', 'payment', 'challenge', 'confirm', 'done'],
      { startStateId: 'cart' },
    );
    const result = compare(previous, head, stepStates);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      previousMinEntries: 1,
      headMinEntries: 2,
      witness: {
        stateIds: ['cart', 'payment', 'challenge', 'confirm', 'done'],
        entryStateIds: ['cart', 'confirm'],
      },
    });
  });

  it('does not report when success is unreachable in either revision', () => {
    const reachable = flow(
      [edge('start', 'verify'), edge('verify', 'done')],
      ['start', 'verify', 'done'],
    );
    const unreachable = flow([edge('start', 'verify')], ['start', 'verify', 'done']);
    expect(compare(reachable, unreachable)).toMatchObject({ status: 'complete', findings: [] });
    expect(compare(unreachable, reachable)).toMatchObject({ status: 'complete', findings: [] });
  });

  it('marks incomplete flows, unknown conditions, dangling edges, and missing starts inconclusive', () => {
    const complete = flow(
      [edge('start', 'verify'), edge('verify', 'done')],
      ['start', 'verify', 'done'],
    );
    expect(compare(complete, { ...complete, status: 'incomplete' })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      findings: [],
    });
    expect(compare(complete, { ...complete, status: 'ambiguous' })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      findings: [],
    });
    expect(
      compare(
        complete,
        flow(
          [edge('start', 'verify', 'unknown'), edge('verify', 'done')],
          ['start', 'verify', 'done'],
        ),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      findings: [],
    });
    expect(
      compare(
        complete,
        flow(
          [edge('start', 'verify'), edge('verify', 'ghost'), edge('verify', 'done')],
          ['start', 'verify', 'done'],
        ),
      ),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      findings: [],
    });
    const noStart: JourneyRequiredStepRepetitionFlow = {
      id: complete.id,
      status: complete.status,
      states: complete.states,
      edges: complete.edges,
    };
    expect(compare(complete, noStart)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      findings: [],
    });
  });

  it('only reports increases from one entry to multiple entries', () => {
    const skippable = flow([edge('start', 'done')], ['start', 'verify', 'done']);
    const repeated = flow(
      [
        edge('start', 'verify'),
        edge('verify', 'mid'),
        edge('mid', 'verify2'),
        edge('verify2', 'done'),
      ],
      ['start', 'verify', 'mid', 'verify2', 'done'],
    );
    expect(compare(skippable, repeated, ['verify', 'verify2']).findings).toEqual([]);

    const alreadyTwo = flow(
      [edge('start', 'v1'), edge('v1', 'm1'), edge('m1', 'v2'), edge('v2', 'done')],
      ['start', 'v1', 'm1', 'v2', 'done'],
    );
    const nowThree = flow(
      [
        edge('start', 'v1'),
        edge('v1', 'm1'),
        edge('m1', 'v2'),
        edge('v2', 'm2'),
        edge('m2', 'v3'),
        edge('v3', 'done'),
      ],
      ['start', 'v1', 'm1', 'v2', 'm2', 'v3', 'done'],
    );
    expect(compare(alreadyTwo, nowThree, ['v1', 'v2', 'v3']).findings).toEqual([]);
  });

  it('chooses tied minimum-entry witnesses deterministically regardless of input order', () => {
    const previous = flow([edge('start', 'v1'), edge('v1', 'done')], ['start', 'v1', 'done']);
    const headEdges = [
      edge('start', 'v1'),
      edge('v1', 'z'),
      edge('z', 'v2'),
      edge('v1', 'a'),
      edge('a', 'v2'),
      edge('v2', 'done'),
    ];
    const headA = flow(headEdges, ['start', 'v1', 'z', 'a', 'v2', 'done']);
    const headB = flow([...headEdges].reverse(), ['done', 'v2', 'a', 'z', 'v1', 'start']);
    const resultA = compare(previous, headA, ['v2', 'v1']);
    const resultB = compare(previous, headB, ['v1', 'v2']);
    expect(resultA).toEqual(resultB);
    expect(resultA.findings[0]?.witness.stateIds).toEqual(['start', 'v1', 'a', 'v2', 'done']);
  });

  it('stops cleanly when the traversal budget is exceeded', () => {
    const previous = flow([edge('start', 'v1'), edge('v1', 'done')], ['start', 'v1', 'done']);
    const head = flow(
      [edge('start', 'v1'), edge('v1', 'm1'), edge('m1', 'v2'), edge('v2', 'done')],
      ['start', 'v1', 'm1', 'v2', 'done'],
    );
    expect(compare(previous, head, ['v1', 'v2'], 'done', 2)).toEqual({
      version: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'traversal_limit_exceeded' }],
      findings: [],
    });
  });

  it('rejects malformed, duplicate, empty-step, and undeclared-start inputs', () => {
    const valid = flow(
      [edge('start', 'verify'), edge('verify', 'done')],
      ['start', 'verify', 'done'],
    );
    expect(() =>
      compareJourneyRequiredStepRepetition({
        previous: { flows: [valid] },
        head: { flows: [{ ...valid, startStateId: 'missing' }] },
        requiredSteps: [{ flowId: 'checkout', stepId: 'check', stateIds: ['verify'] }],
        successStates: [{ flowId: 'checkout', stateId: 'done' }],
      }),
    ).toThrow('invalid normalized input');
    expect(() => compare(valid, valid, [])).toThrow('invalid normalized input');
    expect(() => compare(valid, valid, ['verify', 'verify'])).toThrow('invalid normalized input');
    expect(() => compare(valid, valid, ['verify'], 'done', 0)).toThrow('invalid normalized input');
    expect(
      compareJourneyRequiredStepRepetition({
        previous: { flows: [valid] },
        head: { flows: [valid] },
        requiredSteps: [],
        successStates: [{ flowId: 'checkout', stateId: 'done' }],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });
});
