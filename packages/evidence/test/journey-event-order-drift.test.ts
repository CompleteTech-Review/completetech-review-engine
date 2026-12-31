import { describe, expect, it } from 'vitest';
import {
  compareJourneyEventOrderDrift,
  type JourneyEventOrderInventory,
  type JourneyEventOrderTransition,
} from '../src/journey-event-order-drift.js';

const emission = (event: string, line: number, sequence: number, path = 'src/flow.ts') => ({
  event,
  path,
  line,
  sequence,
});
const transition = (
  flowId: string,
  stateId: string,
  actionId: string,
  emissions: JourneyEventOrderTransition['emissions'],
  complete = true,
): JourneyEventOrderTransition => ({ flowId, stateId, actionId, emissions, complete });
const inventory = (
  transitions: readonly JourneyEventOrderTransition[],
  complete = true,
): JourneyEventOrderInventory => ({ complete, transitions });
const compare = (before: unknown, after: unknown) =>
  compareJourneyEventOrderDrift({ before: before as never, after: after as never });

describe('journey event order drift', () => {
  it('reports a deterministic witness for a reversed retained pair', () => {
    const result = compare(
      inventory([
        transition('checkout', 'payment', 'submit', [
          emission('started', 10, 1),
          emission('paid', 20, 2),
        ]),
      ]),
      inventory([
        transition('checkout', 'payment', 'submit', [
          emission('started', 10, 2),
          emission('paid', 20, 1),
        ]),
      ]),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'order-changed',
        flowId: 'checkout',
        stateId: 'payment',
        actionId: 'submit',
        before: {
          first: { event: 'started', path: 'src/flow.ts', line: 10 },
          second: { event: 'paid', path: 'src/flow.ts', line: 20 },
        },
        after: {
          first: { event: 'paid', path: 'src/flow.ts', line: 20 },
          second: { event: 'started', path: 'src/flow.ts', line: 10 },
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps branches separate and ignores a pure insertion', () => {
    const before = inventory([
      transition('checkout', 'payment', 'submit', [
        emission('started', 10, 1),
        emission('paid', 20, 2),
      ]),
      transition('signup', 'profile', 'continue', [
        emission('viewed', 30, 1),
        emission('saved', 40, 2),
      ]),
    ]);
    const after = inventory([
      transition('checkout', 'payment', 'submit', [
        emission('started', 10, 1),
        emission('extra', 15, 2),
        emission('paid', 20, 3),
      ]),
      transition('signup', 'profile', 'continue', [
        emission('saved', 40, 1),
        emission('viewed', 30, 2),
      ]),
      transition('other', 'payment', 'submit', [
        emission('started', 10, 1),
        emission('paid', 20, 2),
      ]),
    ]);
    const result = compare(before, after);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({ code: 'order-changed', flowId: 'signup' });
  });

  it('disambiguates repeated event names by normalized emission location', () => {
    const result = compare(
      inventory([
        transition('flow', 'state', 'act', [emission('step', 10, 1), emission('step', 20, 2)]),
      ]),
      inventory([
        transition('flow', 'state', 'act', [emission('step', 20, 1), emission('step', 10, 2)]),
      ]),
    );
    expect(result.diagnostics[0]).toMatchObject({
      code: 'order-changed',
      before: { first: { line: 10 }, second: { line: 20 } },
      after: { first: { line: 20 }, second: { line: 10 } },
    });
  });

  it('marks incomplete traces, duplicate positions, and repeated identities inconclusive', () => {
    const base = transition('flow', 'state', 'act', [emission('a', 10, 1), emission('b', 20, 2)]);
    expect(
      compare(
        inventory([base]),
        inventory([transition('flow', 'state', 'act', base.emissions, false)]),
      ).diagnostics,
    ).toEqual([
      {
        code: 'inconclusive',
        reason: 'incomplete-trace',
        flowId: 'flow',
        stateId: 'state',
        actionId: 'act',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(
      compare(
        inventory([
          transition('flow', 'state', 'act', [emission('a', 10, 1), emission('b', 20, 1)]),
        ]),
        inventory([base]),
      ).diagnostics[0],
    ).toMatchObject({ code: 'inconclusive', reason: 'duplicate-sequence-position' });
    expect(
      compare(
        inventory([
          transition('flow', 'state', 'act', [emission('a', 10, 1), emission('a', 10, 2)]),
        ]),
        inventory([base]),
      ).diagnostics[0],
    ).toMatchObject({ code: 'inconclusive', reason: 'ambiguous-repetition' });
  });
});
