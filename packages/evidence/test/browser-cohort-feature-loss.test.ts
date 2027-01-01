import { describe, expect, it } from 'vitest';
import { assessBrowserCohortFeatureLoss } from '../src/browser-cohort-feature-loss.js';

const chrome = { browser: 'chrome', version: '120' };
const safari = { browser: 'safari', version: '17' };
const row = (
  feature: string,
  target: typeof chrome,
  support: 'supported' | 'unsupported' | 'partial' | 'unknown',
) => ({ feature, ...target, support });
const run = (value: unknown) => assessBrowserCohortFeatureLoss(value as never);

describe('browser cohort feature loss', () => {
  it('partitions journeys independently when two journeys share a feature', () => {
    const result = run({
      journeys: [
        { id: 'checkout', features: ['shared', 'pay'] },
        { id: 'profile', features: ['shared', 'avatar'] },
      ],
      targets: [chrome],
      before: {
        revision: 'r1',
        entries: ['shared', 'pay', 'avatar'].map((f) => row(f, chrome, 'supported')),
      },
      after: {
        revision: 'r2',
        entries: [
          row('shared', chrome, 'supported'),
          row('pay', chrome, 'unsupported'),
          row('avatar', chrome, 'supported'),
        ],
      },
    });
    expect(result.journeys.map((journey) => journey.targets[0])).toEqual([
      { target: chrome, disposition: 'newly-unsupported', lostFeatures: ['pay'] },
      { target: chrome, disposition: 'retained', lostFeatures: [] },
    ]);
  });

  it('reports every simultaneous loss even when cohort gains hide it in aggregate totals', () => {
    const result = run({
      journeys: [{ id: 'journey', features: ['a', 'b', 'c'] }],
      targets: [chrome, safari],
      before: {
        revision: 'r1',
        entries: [
          row('a', chrome, 'supported'),
          row('b', chrome, 'supported'),
          row('c', chrome, 'supported'),
          row('a', safari, 'unsupported'),
          row('b', safari, 'unsupported'),
          row('c', safari, 'supported'),
        ],
      },
      after: {
        revision: 'r2',
        entries: [
          row('a', chrome, 'unsupported'),
          row('b', chrome, 'unsupported'),
          row('c', chrome, 'supported'),
          row('a', safari, 'supported'),
          row('b', safari, 'supported'),
          row('c', safari, 'supported'),
        ],
      },
    });
    expect(
      result.journeys[0]?.targets.map((item) => [item.disposition, item.lostFeatures]),
    ).toEqual([
      ['newly-unsupported', ['a', 'b']],
      ['newly-supported', []],
    ]);
  });

  it('keeps browser/version identities distinct and results stable under shuffled input', () => {
    const journeys = [{ id: 'flow', features: ['a', 'b'] }];
    const beforeEntries = [
      row('a', chrome, 'supported'),
      row('b', chrome, 'supported'),
      row('a', safari, 'supported'),
      row('b', safari, 'unsupported'),
    ];
    const afterEntries = [
      row('a', chrome, 'unsupported'),
      row('b', chrome, 'supported'),
      row('a', safari, 'supported'),
      row('b', safari, 'supported'),
    ];
    const first = run({
      journeys,
      targets: [chrome, safari],
      before: { revision: 'r1', entries: beforeEntries },
      after: { revision: 'r2', entries: afterEntries },
    });
    const shuffled = run({
      journeys,
      targets: [safari, chrome],
      before: { revision: 'r1', entries: [...beforeEntries].reverse() },
      after: { revision: 'r2', entries: [...afterEntries].reverse() },
    });
    expect(
      first.journeys[0]?.targets.map((item) => [item.target, item.disposition, item.lostFeatures]),
    ).toEqual([
      [chrome, 'newly-unsupported', ['a']],
      [safari, 'newly-supported', []],
    ]);
    expect(shuffled.journeys[0]?.targets).toEqual([
      first.journeys[0]?.targets[1],
      first.journeys[0]?.targets[0],
    ]);
  });

  it('leaves missing, partial and unknown rows unresolved and rejects malformed rosters', () => {
    const result = run({
      journeys: [
        { id: 'missing', features: ['absent'] },
        { id: 'partial', features: ['partial'] },
        { id: 'unknown', features: ['unknown'] },
      ],
      targets: [chrome],
      before: {
        revision: 'r1',
        entries: [row('partial', chrome, 'partial'), row('unknown', chrome, 'unknown')],
      },
      after: {
        revision: 'r2',
        entries: [row('partial', chrome, 'supported'), row('unknown', chrome, 'unsupported')],
      },
    });
    expect(result.journeys.map((journey) => journey.targets[0]?.disposition)).toEqual([
      'unresolved',
      'unresolved',
      'unresolved',
    ]);
    expect(() =>
      run({ journeys: [{ id: 'bad', features: ['a', 'a'] }], targets: [chrome] }),
    ).toThrow('invalid normalized input');
    expect(() => run({ journeys: [], targets: [chrome, { ...chrome }] })).toThrow(
      'invalid normalized input',
    );
  });

  it('rejects different target rosters only at the input boundary and reports incomplete tables as unresolved', () => {
    const result = run({
      journeys: [{ id: 'flow', features: ['a', 'b'] }],
      targets: [chrome],
      before: { revision: 'r1', entries: [row('a', chrome, 'supported')] },
      after: {
        revision: 'r2',
        entries: [row('a', chrome, 'supported'), row('b', chrome, 'supported')],
      },
    });
    expect(result.journeys[0]?.targets[0]?.disposition).toBe('unresolved');
    expect(() =>
      run({
        journeys: [{ id: 'flow', features: ['a'] }],
        targets: [chrome, { browser: 'chrome', version: '121' }],
      }),
    ).not.toThrow();
  });
});
