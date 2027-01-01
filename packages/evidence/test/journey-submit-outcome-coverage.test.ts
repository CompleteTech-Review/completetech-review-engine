import { describe, expect, it } from 'vitest';
import {
  compareJourneySubmitOutcomeCoverage,
  type JourneySubmitOutcomeInventory,
} from '../src/journey-submit-outcome-coverage.js';

const source = (line: number) => ({ path: 'checkout.tsx', line });
const action = (
  flowId: string,
  stateId: string,
  outcomes: string[],
  extra: Partial<JourneySubmitOutcomeInventory['actions'][number]> = {},
) => ({ flowId, stateId, action: 'submit', outcomes, source: source(10), ...extra });
const response = (
  flowId: string,
  stateId: string,
  outcome: string,
  extra: Partial<JourneySubmitOutcomeInventory['responses'][number]> = {},
) => ({ flowId, stateId, action: 'submit', outcome, source: source(20), ...extra });
const inventory = (
  actions: JourneySubmitOutcomeInventory['actions'],
  responses: JourneySubmitOutcomeInventory['responses'],
  complete = true,
): JourneySubmitOutcomeInventory => ({ complete, actions, responses });
const compare = (before: JourneySubmitOutcomeInventory, after: JourneySubmitOutcomeInventory) =>
  compareJourneySubmitOutcomeCoverage({ before, after });
const empty = inventory([], []);

describe('journey submit outcome coverage', () => {
  it('recognizes handled success, validation error and cancellation outcomes', () => {
    const snapshot = inventory(
      [action('checkout', 'form', ['success', 'validation-error', 'cancelled'])],
      ['success', 'validation-error', 'cancelled'].map((outcome) =>
        response('checkout', 'form', outcome),
      ),
    );
    expect(compare(empty, snapshot).diagnostics).toEqual([]);
  });

  it('reports a newly declared outcome without a handler with action source and outcome', () => {
    const before = inventory(
      [action('checkout', 'form', ['success'])],
      [response('checkout', 'form', 'success')],
    );
    const after = inventory(
      [action('checkout', 'form', ['success', 'validation-error'])],
      [response('checkout', 'form', 'success')],
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        code: 'unhandled-outcome',
        flowId: 'checkout',
        stateId: 'form',
        action: 'submit',
        outcome: 'validation-error',
        source: { path: 'checkout.tsx', line: 10 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports a removed handler for an outcome stable across revisions', () => {
    const before = inventory(
      [action('checkout', 'form', ['success'])],
      [response('checkout', 'form', 'success')],
    );
    const after = inventory([action('checkout', 'form', ['success'])], []);
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'removed-handler', outcome: 'success', source: { path: 'checkout.tsx', line: 20 } },
    ]);
  });

  it('applies an explicit catch all response to every declared outcome', () => {
    const before = inventory(
      [action('checkout', 'form', ['success'])],
      [response('checkout', 'form', 'success')],
    );
    const after = inventory(
      [action('checkout', 'form', ['success', 'cancelled'])],
      [response('checkout', 'form', '*', { catchAll: true })],
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('keys actions by flow and state even when action names match', () => {
    const before = inventory(
      [action('checkout', 'form', ['success']), action('profile', 'form', ['success'])],
      [response('checkout', 'form', 'success'), response('profile', 'form', 'success')],
    );
    const after = inventory(
      [action('checkout', 'form', ['success']), action('profile', 'form', ['success'])],
      [response('checkout', 'form', 'success')],
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      { code: 'removed-handler', flowId: 'profile', stateId: 'form', outcome: 'success' },
    ]);
  });

  it('deduplicates redundant declarations and is deterministic for reordered inputs', () => {
    const before = inventory(
      [action('checkout', 'form', ['success', 'success'])],
      [response('checkout', 'form', 'success')],
    );
    const after = inventory(
      [action('other', 'form', ['ok']), action('checkout', 'form', ['success'])],
      [response('other', 'form', 'ok'), response('checkout', 'form', 'success')],
    );
    const reordered = inventory(after.actions.slice().reverse(), after.responses.slice().reverse());
    expect(compare(before, after)).toEqual(compare(before, reordered));
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('does not claim deltas from incomplete or dynamically conditional observations', () => {
    const old = inventory(
      [action('checkout', 'form', ['success'])],
      [response('checkout', 'form', 'success')],
    );
    const partial = inventory([action('checkout', 'form', ['success', 'cancelled'])], [], false);
    expect(compare(old, partial)).toMatchObject({ status: 'inconclusive' });
    const dynamic = inventory(
      [action('checkout', 'form', ['success', 'cancelled'], { dynamicOutcomes: 'unknown' })],
      [response('checkout', 'form', 'success')],
    );
    expect(compare(old, dynamic)).toMatchObject({ status: 'inconclusive' });
  });

  it('does not infer reachability from another action', () => {
    const before = inventory(
      [
        action('checkout', 'form', ['success']),
        action('checkout', 'form', ['success'], { action: 'retry' }),
      ],
      [response('checkout', 'form', 'success')],
    );
    const after = inventory(
      [
        action('checkout', 'form', ['success']),
        action('checkout', 'form', ['success'], { action: 'retry' }),
      ],
      [
        response('checkout', 'form', 'success'),
        response('checkout', 'form', 'success', { action: 'retry' }),
      ],
    );
    expect(compare(before, after).diagnostics).toEqual([]);
  });
});
