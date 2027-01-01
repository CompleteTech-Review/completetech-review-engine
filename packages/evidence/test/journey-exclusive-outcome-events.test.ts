import { describe, expect, it } from 'vitest';
import {
  JOURNEY_EXCLUSIVE_OUTCOME_EVENTS_VERSION,
  compareJourneyExclusiveOutcomeEvents,
  type JourneyExclusiveOutcomeFlow,
  type JourneyExclusiveOutcomeInventory,
  type JourneyExclusiveOutcomeTransition,
} from '../src/journey-exclusive-outcome-events.js';

const edge = (
  stateId: string,
  actionId: string,
  nextStateId: string,
  emittedEvents: readonly string[],
  extra: Partial<JourneyExclusiveOutcomeTransition> = {},
): JourneyExclusiveOutcomeTransition => ({
  stateId,
  actionId,
  nextStateId,
  emittedEvents,
  ...extra,
});
const flow = (
  flowId: string,
  transitions: readonly JourneyExclusiveOutcomeTransition[],
  complete = true,
): JourneyExclusiveOutcomeFlow => ({ flowId, complete, startStateId: 'start', transitions });
const inventory = (...flows: JourneyExclusiveOutcomeFlow[]): JourneyExclusiveOutcomeInventory => ({
  complete: true,
  flows,
});
const compare = (
  before: JourneyExclusiveOutcomeInventory,
  after: JourneyExclusiveOutcomeInventory,
) =>
  compareJourneyExclusiveOutcomeEvents({
    exclusivePairs: [{ firstEvent: 'approved', secondEvent: 'declined' }],
    before,
    after,
  });

describe('journey exclusive outcome events', () => {
  it('reports the shortest deterministic witness when a sequential path gains both events', () => {
    const result = compare(
      inventory(
        flow('checkout', [
          edge('start', 'review', 'reviewed', []),
          edge('reviewed', 'approve', 'done', ['approved']),
        ]),
      ),
      inventory(
        flow('checkout', [
          edge('start', 'review', 'reviewed', []),
          edge('reviewed', 'approve', 'approved', ['approved']),
          edge('approved', 'decline', 'done', ['declined']),
        ]),
      ),
    );
    expect(result).toEqual({
      validatorVersion: JOURNEY_EXCLUSIVE_OUTCOME_EVENTS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'exclusive-outcomes-on-one-attempt',
          flowId: 'checkout',
          events: ['approved', 'declined'],
          witness: [
            { stateId: 'start', actionId: 'review', nextStateId: 'reviewed' },
            { stateId: 'reviewed', actionId: 'approve', nextStateId: 'approved' },
            { stateId: 'approved', actionId: 'decline', nextStateId: 'done' },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('does not combine mutually exclusive branches at a join', () => {
    const graph = flow('checkout', [
      edge('start', 'approve', 'approved', ['approved']),
      edge('start', 'decline', 'declined', ['declined']),
      edge('approved', 'join', 'done', []),
      edge('declined', 'join', 'done', []),
    ]);
    expect(compare(inventory(graph), inventory(graph)).diagnostics).toEqual([]);
  });

  it('tracks reversed emission order and chooses a stable shortest path', () => {
    const before = inventory(flow('checkout', []));
    const first = flow('checkout', [
      edge('start', 'z', 'z', ['declined']),
      edge('z', 'finish', 'done', ['approved']),
      edge('start', 'a', 'a', ['approved']),
      edge('a', 'finish', 'done', ['declined']),
    ]);
    const result = compare(before, inventory(first));
    expect(result.diagnostics[0]).toMatchObject({
      witness: [
        { stateId: 'start', actionId: 'a', nextStateId: 'a' },
        { stateId: 'a', actionId: 'finish', nextStateId: 'done' },
      ],
    });
  });

  it('clears event history at an explicit attempt boundary', () => {
    const graph = flow('checkout', [
      edge('start', 'approve', 'retry', ['approved']),
      edge('retry', 'restart', 'again', [], { attemptBoundary: true }),
      edge('again', 'decline', 'done', ['declined']),
    ]);
    expect(compare(inventory(flow('checkout', [])), inventory(graph)).diagnostics).toEqual([]);
  });

  it('ignores a conflict that existed before the retained submission', () => {
    const graph = flow('checkout', [
      edge('start', 'approve', 'approved', ['approved']),
      edge('approved', 'decline', 'done', ['declined']),
    ]);
    expect(compare(inventory(graph), inventory(graph)).diagnostics).toEqual([]);
  });

  it('returns uncertainty for unknown conditions, incomplete graphs, and missing emissions', () => {
    const old = inventory(flow('checkout', []));
    const unknown = compare(
      old,
      inventory(
        flow('checkout', [edge('start', 'maybe', 'done', ['approved'], { condition: 'unknown' })]),
      ),
    );
    expect(unknown.status).toBe('inconclusive');
    expect(unknown.diagnostics).toMatchObject([{ reason: 'unknown-condition' }]);
    const incomplete = compare(old, { complete: true, flows: [flow('checkout', [], false)] });
    expect(incomplete.diagnostics).toMatchObject([{ reason: 'incomplete-flow' }]);
    const missing = compare(
      old,
      inventory(flow('checkout', [{ stateId: 'start', actionId: 'unknown', nextStateId: 'done' }])),
    );
    expect(missing.diagnostics).toMatchObject([{ reason: 'missing-emissions' }]);
  });
});
