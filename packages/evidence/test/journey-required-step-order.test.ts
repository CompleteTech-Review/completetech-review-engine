import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyRequiredStepOrder,
  JOURNEY_REQUIRED_STEP_ORDER_VERSION,
  type JourneyRequiredStepOrderInput,
} from '../src/journey-required-step-order.js';
import type { JourneyRequiredStepFlow } from '../src/journey-required-step-bypass.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(
  here,
  '../../../fixtures/evaluation/journey-required-step-order-v1.json',
);

interface FixtureCase {
  readonly id: string;
  readonly description: string;
  readonly expectedStatus: 'complete' | 'inconclusive';
  readonly expectedOrderViolations: number;
  readonly expectedSkipped: number;
  readonly expectedWitnessStateIds?: readonly string[];
  readonly input: JourneyRequiredStepOrderInput;
}

const state = (id: string, line = 1) => ({ id, source: { path: `journeys/${id}.ts`, line } });
const edge = (from: string, to: string, condition?: 'known' | 'unknown') => ({
  from,
  to,
  ...(condition ? { condition } : {}),
  source: { path: `journeys/${from}-${to}.ts`, line: 2 },
});
const makeFlow = (
  edges: JourneyRequiredStepFlow['edges'],
  states = ['start', 'review', 'payment', 'done'],
  status: JourneyRequiredStepFlow['status'] = 'complete',
  id = 'checkout',
): JourneyRequiredStepFlow => ({
  id,
  status,
  states: states.map((name, index) => state(name, index + 1)),
  edges,
});
const compare = (
  beforeFlow: JourneyRequiredStepFlow,
  afterFlow: JourneyRequiredStepFlow,
  overrides: Partial<JourneyRequiredStepOrderInput> = {},
) =>
  compareJourneyRequiredStepOrder({
    before: { flows: [beforeFlow] },
    after: { flows: [afterFlow] },
    orderedMilestones: [{ flowId: 'checkout', firstStateId: 'review', secondStateId: 'payment' }],
    entryStates: [{ flowId: 'checkout', stateId: 'start' }],
    successStates: [{ flowId: 'checkout', stateId: 'done' }],
    ...overrides,
  });

describe('journey required step order', () => {
  it('scores every labeled example in the evaluation corpus', () => {
    const corpus = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
      version: string;
      cases: FixtureCase[];
    };
    expect(corpus.version).toBe(JOURNEY_REQUIRED_STEP_ORDER_VERSION);
    for (const example of corpus.cases) {
      const result = compareJourneyRequiredStepOrder(example.input);
      expect(result.version, example.id).toBe(JOURNEY_REQUIRED_STEP_ORDER_VERSION);
      expect(result.evidenceLevel, example.id).toBe('model_inferred');
      expect(result.status, example.id).toBe(example.expectedStatus);
      expect(result.findings, example.id).toHaveLength(example.expectedOrderViolations);
      expect(result.skipped, example.id).toHaveLength(example.expectedSkipped);
      if (example.expectedWitnessStateIds) {
        expect(result.findings[0]?.path.stateIds, example.id).toEqual(
          example.expectedWitnessStateIds,
        );
      }
    }
  });

  it('reports reversed order with deterministic path and state source locations', () => {
    const before = makeFlow([
      edge('start', 'review'),
      edge('review', 'payment'),
      edge('payment', 'done'),
    ]);
    const after = makeFlow(
      [
        edge('start', 'z'),
        edge('z', 'payment'),
        edge('start', 'a'),
        edge('a', 'payment'),
        edge('payment', 'review'),
        edge('review', 'done'),
      ],
      ['start', 'z', 'a', 'review', 'payment', 'done'],
    );
    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        code: 'required-step-order-reversed',
        flowId: 'checkout',
        entryStateId: 'start',
        successStateId: 'done',
        firstStateId: 'review',
        secondStateId: 'payment',
        path: {
          stateIds: ['start', 'a', 'payment', 'review', 'done'],
          states: [
            { id: 'start', source: { path: 'journeys/start.ts', line: 1 } },
            { id: 'a', source: { path: 'journeys/a.ts', line: 3 } },
            { id: 'payment', source: { path: 'journeys/payment.ts', line: 5 } },
            { id: 'review', source: { path: 'journeys/review.ts', line: 4 } },
            { id: 'done', source: { path: 'journeys/done.ts', line: 6 } },
          ],
          transitions: [
            { from: 'start', to: 'a', source: { path: 'journeys/start-a.ts', line: 2 } },
            { from: 'a', to: 'payment', source: { path: 'journeys/a-payment.ts', line: 2 } },
            {
              from: 'payment',
              to: 'review',
              source: { path: 'journeys/payment-review.ts', line: 2 },
            },
            { from: 'review', to: 'done', source: { path: 'journeys/review-done.ts', line: 2 } },
          ],
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.skipped).toEqual([]);
  });

  it('does not mutate caller inputs', () => {
    const input: JourneyRequiredStepOrderInput = {
      before: {
        flows: [
          makeFlow([edge('start', 'review'), edge('review', 'payment'), edge('payment', 'done')]),
        ],
      },
      after: {
        flows: [
          makeFlow([edge('start', 'payment'), edge('payment', 'review'), edge('review', 'done')]),
        ],
      },
      orderedMilestones: [{ flowId: 'checkout', firstStateId: 'review', secondStateId: 'payment' }],
      entryStates: [{ flowId: 'checkout', stateId: 'start' }],
      successStates: [{ flowId: 'checkout', stateId: 'done' }],
    };
    const snapshot = JSON.stringify(input);
    compareJourneyRequiredStepOrder(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('treats unknown edge conditions and missing declarations as inconclusive', () => {
    const clean = makeFlow([
      edge('start', 'review'),
      edge('review', 'payment'),
      edge('payment', 'done'),
    ]);
    const unknownCondition = makeFlow([
      edge('start', 'payment', 'unknown'),
      edge('payment', 'review'),
      edge('review', 'done'),
    ]);
    expect(compare(clean, unknownCondition)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
      findings: [],
      skipped: [],
    });
    expect(compare(clean, clean, { orderedMilestones: [] }).status).toBe('inconclusive');
    expect(compare(clean, clean, { entryStates: [] }).status).toBe('inconclusive');
    expect(compare(clean, clean, { successStates: [] }).status).toBe('inconclusive');
  });

  it('keeps skipped milestones separate from order violations', () => {
    const before = makeFlow([
      edge('start', 'review'),
      edge('review', 'payment'),
      edge('payment', 'done'),
    ]);
    const after = makeFlow([
      edge('start', 'review'),
      edge('review', 'payment'),
      edge('payment', 'done'),
      edge('start', 'payment'),
    ]);
    const result = compare(before, after);
    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        code: 'milestone-skipped',
        flowId: 'checkout',
        entryStateId: 'start',
        successStateId: 'done',
        skippedStateId: 'review',
        classification: 'new-reachability',
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('handles entry state equal to second milestone and rejects identical milestones', () => {
    const before = makeFlow([
      edge('start', 'review'),
      edge('review', 'payment'),
      edge('payment', 'done'),
    ]);
    const after = makeFlow([edge('payment', 'review'), edge('review', 'done')]);
    const result = compare(before, after, {
      entryStates: [{ flowId: 'checkout', stateId: 'payment' }],
    });
    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.path.stateIds).toEqual(['payment', 'review', 'done']);

    expect(() =>
      compare(before, after, {
        orderedMilestones: [
          { flowId: 'checkout', firstStateId: 'review', secondStateId: 'review' },
        ],
      }),
    ).toThrow('invalid normalized input');
  });

  it('rejects malformed, duplicate, or undeclared start inputs', () => {
    const valid = makeFlow([
      edge('start', 'review'),
      edge('review', 'payment'),
      edge('payment', 'done'),
    ]);
    expect(() => compare(valid, { ...valid, startStateId: 'missing' })).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      compare(valid, valid, {
        orderedMilestones: [
          { flowId: 'checkout', firstStateId: 'review', secondStateId: 'payment' },
          { flowId: 'checkout', firstStateId: 'review', secondStateId: 'payment' },
        ],
      }),
    ).toThrow('invalid normalized input');
  });

  it('does not flag pre-existing reversed order and detects newly reversed order in retry cycles', () => {
    const preReversed = makeFlow([
      edge('start', 'payment'),
      edge('payment', 'review'),
      edge('review', 'done'),
    ]);
    expect(compare(preReversed, preReversed).findings).toEqual([]);

    const orderedWithRetry = makeFlow([
      edge('start', 'review'),
      edge('review', 'payment'),
      edge('payment', 'review'),
      edge('payment', 'done'),
    ]);
    expect(compare(orderedWithRetry, orderedWithRetry).findings).toEqual([]);

    const deadEndWrongOrder = makeFlow(
      [edge('start', 'payment'), edge('payment', 'review'), edge('review', 'error')],
      ['start', 'review', 'payment', 'error', 'done'],
    );
    expect(compare(orderedWithRetry, deadEndWrongOrder).findings).toEqual([]);
  });
});
