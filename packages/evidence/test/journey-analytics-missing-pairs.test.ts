import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyAnalyticsMissingPairs,
  JOURNEY_ANALYTICS_MISSING_PAIRS_VERSION,
  type JourneyAnalyticsInventory,
  type JourneyAnalyticsMissingPairDiagnostic,
  type JourneyAnalyticsTerminal,
} from '../src/journey-analytics-missing-pairs.js';

const pair = { pairId: 'request', startEvent: 'request_started', finishEvent: 'request_finished' };
const flow = (
  transitions: JourneyAnalyticsInventory['flows'][number]['transitions'],
  terminals: readonly JourneyAnalyticsTerminal[] = [{ stateId: 'done', kind: 'success' }],
) => ({
  complete: true,
  eventPairs: [pair],
  flows: [{ flowId: 'f', complete: true, startStateId: 'start', terminals, transitions }],
});
const transition = (
  stateId: string,
  actionId: string,
  nextStateId: string,
  emittedEvents: readonly string[],
) => ({ stateId, actionId, nextStateId, emittedEvents });
const baseline = flow([
  transition('start', 'finish', 'done', ['request_started', 'request_finished']),
]);
const compare = (after: JourneyAnalyticsInventory) =>
  compareJourneyAnalyticsMissingPairs({ before: baseline, after });
const exact = (diagnostic: JourneyAnalyticsMissingPairDiagnostic) => {
  if (diagnostic.code === 'uncertain') return diagnostic;
  const { evidenceLevel: _evidenceLevel, ...label } = diagnostic;
  return label;
};

describe('journey analytics missing event pairs', () => {
  it('replays local fixture labels and scores exact witnesses while separating unknown cases', () => {
    const path = fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/journey-analytics-missing-pairs-v1/corpus.json',
        import.meta.url,
      ),
    );
    const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
      version: number;
      eventPairs: (typeof pair)[];
      cases: {
        id: string;
        scored: boolean;
        before: JourneyAnalyticsInventory;
        after: JourneyAnalyticsInventory;
        expected: unknown[];
      }[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'retry-cycle-unmatched',
      'alternate-balanced-branches-clean',
      'missing-emission-unknown',
    ]);
    let tp = 0;
    let fp = 0;
    let fn = 0;
    const unknown: string[] = [];
    for (const fixture of corpus.cases) {
      const result = compareJourneyAnalyticsMissingPairs({
        before: { ...fixture.before, eventPairs: corpus.eventPairs },
        after: { ...fixture.after, eventPairs: corpus.eventPairs },
      });
      expect(result.validatorVersion).toBe(JOURNEY_ANALYTICS_MISSING_PAIRS_VERSION);
      expect(result.evidenceLevel).toBe('model_inferred');
      const actual = result.diagnostics
        .filter((item) => item.code === 'unmatched-event-pair')
        .map(exact);
      if (!fixture.scored) {
        unknown.push(fixture.id);
        expect(result.status).toBe('inconclusive');
        continue;
      }
      expect(actual).toEqual(fixture.expected);
      const keys = (items: unknown[]) => items.map((item) => JSON.stringify(item));
      const actualKeys = keys(actual);
      const expectedKeys = keys(fixture.expected);
      const remaining = [...expectedKeys];
      for (const key of actualKeys) {
        const at = remaining.indexOf(key);
        if (at < 0) fp++;
        else {
          tp++;
          remaining.splice(at, 1);
        }
      }
      fn += remaining.length;
      expect(result.status).toBe('complete');
    }
    expect({ tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn), unknown }).toEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
      unknown: ['missing-emission-unknown'],
    });
  });

  it('does not let a finish before start satisfy a later start, and tracks a second start after finish', () => {
    const after = flow([
      transition('start', 'first', 'middle', ['request_finished', 'request_started']),
      transition('middle', 'second', 'done', ['request_finished', 'request_started']),
    ]);
    const result = compare(after);
    expect(
      result.diagnostics
        .filter((item) => item.code === 'unmatched-event-pair')
        .map((item) => (item.code === 'unmatched-event-pair' ? item.witness : [])),
    ).toEqual([
      [
        { stateId: 'start', actionId: 'first', nextStateId: 'middle' },
        { stateId: 'middle', actionId: 'second', nextStateId: 'done' },
      ],
    ]);
  });

  it('replays events on an edge in recorded order', () => {
    const finishThenStart = compare(
      flow([transition('start', 'edge', 'done', ['request_finished', 'request_started'])]),
    );
    const startThenFinish = compare(
      flow([transition('start', 'edge', 'done', ['request_started', 'request_finished'])]),
    );
    expect(finishThenStart.diagnostics.some((item) => item.code === 'unmatched-event-pair')).toBe(
      true,
    );
    expect(startThenFinish.diagnostics).toEqual([]);
  });

  it('honors explicit cancellation exemptions only on cancellation terminals', () => {
    const cancellation = [
      { stateId: 'done', kind: 'cancellation' as const, exemptPairIds: ['request'] },
    ];
    expect(
      compare(flow([transition('start', 'begin', 'done', ['request_started'])], cancellation))
        .diagnostics,
    ).toEqual([]);
    expect(
      compare(
        flow(
          [transition('start', 'begin', 'done', ['request_started'])],
          [{ stateId: 'done', kind: 'cancellation' as const }],
        ),
      ).diagnostics.some((item) => item.code === 'unmatched-event-pair'),
    ).toBe(true);
    expect(() =>
      compareJourneyAnalyticsMissingPairs({
        before: baseline,
        after: {
          ...flow(
            [transition('start', 'begin', 'done', [])],
            [{ stateId: 'done', kind: 'success', exemptPairIds: ['request'] }],
          ),
        },
      }),
    ).toThrow();
  });

  it('marks overlapping starts and incomplete paths uncertain, not as clean or definite findings', () => {
    const overlap = compare(
      flow([transition('start', 'again', 'done', ['request_started', 'request_started'])]),
    );
    expect(overlap.status).toBe('inconclusive');
    expect(overlap.diagnostics).toEqual([
      {
        code: 'uncertain',
        flowId: 'f',
        reason: 'overlapping-starts',
        evidenceLevel: 'model_inferred',
      },
    ]);
    const incomplete = compare({
      ...flow([transition('start', 'go', 'done', ['request_started'])]),
      flows: [
        {
          ...flow([transition('start', 'go', 'done', ['request_started'])]).flows[0]!,
          complete: false,
        },
      ],
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(
      incomplete.diagnostics.some(
        (item) => item.code === 'uncertain' && item.reason === 'incomplete-flow',
      ),
    ).toBe(true);
  });

  it('uses a stable shortest witness and ignores preexisting unmatched paths', () => {
    const before = flow([transition('start', 'begin', 'done', ['request_started'])]);
    const after = flow([
      transition('start', 'long', 'middle', ['request_started']),
      transition('middle', 'finish-long', 'done', []),
      transition('start', 'short', 'done', ['request_started']),
    ]);
    const result = compareJourneyAnalyticsMissingPairs({ before, after });
    expect(result.diagnostics).toEqual([]);
    const fixedBefore = flow([
      transition('start', 'balanced', 'done', ['request_started', 'request_finished']),
    ]);
    const head = flow([
      transition('start', 'b', 'mid-b', ['request_started']),
      transition('start', 'a', 'mid-a', ['request_started']),
      transition('mid-b', 'end-b', 'done', []),
      transition('mid-a', 'end-a', 'done', []),
    ]);
    const found = compareJourneyAnalyticsMissingPairs({ before: fixedBefore, after: head });
    expect(found.diagnostics[0]).toMatchObject({
      code: 'unmatched-event-pair',
      witness: [{ actionId: 'a' }, { actionId: 'end-a' }],
    });
  });
});
