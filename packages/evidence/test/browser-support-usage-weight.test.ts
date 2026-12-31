import { describe, expect, it } from 'vitest';
import { measureBrowserSupportUsageWeight } from '../src/browser-support-usage-weight.js';

const targets = [
  { browser: 'alpha', version: '1.0', weight: 40 },
  { browser: 'beta', version: '2', weight: 30 },
  { browser: 'gamma', version: '3', weight: 20 },
  { browser: 'zero', version: '0', weight: 0 },
];
const features = ['css.grid', 'css.subgrid'];
const observation = (
  browser: string,
  version: string,
  feature: string,
  status: 'supported' | 'unsupported' | 'partial' | 'unknown',
) => ({ browser, version, feature, status });
const complete = (overrides: ReturnType<typeof observation>[] = []) =>
  targets.flatMap(({ browser, version }) =>
    features.map(
      (feature) =>
        overrides.find(
          (item) =>
            item.browser === browser && item.version === version && item.feature === feature,
        ) ?? observation(browser, version, feature, 'supported'),
    ),
  );
const run = (input: unknown) => measureBrowserSupportUsageWeight(input as never);

describe('browser support usage weight', () => {
  it('counts a target once when multiple required features lose support and reports mixed gains and losses', () => {
    const result = run({
      requiredFeatures: features,
      targets,
      tableRevision: 'support-pin-1',
      before: complete([
        observation('beta', '2', 'css.grid', 'unsupported'),
        observation('gamma', '3', 'css.subgrid', 'unsupported'),
      ]),
      after: complete([
        observation('alpha', '1.0', 'css.grid', 'unsupported'),
        observation('alpha', '1.0', 'css.subgrid', 'unsupported'),
        observation('beta', '2', 'css.grid', 'unsupported'),
        observation('gamma', '3', 'css.subgrid', 'supported'),
      ]),
    });

    expect(result.denominator).toBe(90);
    expect(result.newlyAffectedWeight).toBe(40);
    expect(result.recoveredWeight).toBe(20);
    expect(result.unresolvedWeight).toBe(0);
    expect(result.newlyAffected.map(({ browser }) => browser)).toEqual(['alpha']);
    expect(result.newlyAffected[0]?.unsupportedFeatures).toEqual(['css.grid', 'css.subgrid']);
    expect(result.recovered.map(({ browser }) => browser)).toEqual(['gamma']);
    expect(result.provenance.evidenceLevel).toBe('static_tool');
  });

  it('places missing, partial and unknown support in unresolved and withholds static evidence', () => {
    const before = complete([
      observation('alpha', '1.0', 'css.grid', 'partial'),
      observation('beta', '2', 'css.grid', 'unsupported'),
    ]);
    const after = complete([
      observation('alpha', '1.0', 'css.grid', 'unsupported'),
      observation('beta', '2', 'css.grid', 'partial'),
    ]).filter((item) => !(item.browser === 'gamma' && item.feature === 'css.subgrid'));

    const result = run({
      requiredFeatures: features,
      targets,
      tableRevision: 'support-pin-1',
      before,
      after,
    });

    expect(result.newlyAffectedWeight).toBe(0);
    expect(result.recoveredWeight).toBe(0);
    expect(result.unresolvedWeight).toBe(90);
    expect(result.unresolved.map(({ browser }) => browser)).toEqual(['alpha', 'beta', 'gamma']);
    expect(result.provenance.evidenceLevel).toBe('unknown');
  });

  it('matches exact browser version strings and keeps zero-weight targets out of witnesses', () => {
    const result = run({
      requiredFeatures: ['css.grid'],
      targets: [targets[0], targets[3]],
      before: [
        observation('alpha', '1.0', 'css.grid', 'supported'),
        observation('zero', '0', 'css.grid', 'supported'),
      ],
      after: [
        observation('alpha', '1.0', 'css.grid', 'unsupported'),
        observation('zero', '0', 'css.grid', 'unsupported'),
      ],
    });

    expect(result.denominator).toBe(40);
    expect(result.newlyAffectedWeight).toBe(40);
    expect(result.unresolvedWeight).toBe(0);
    expect(result.newlyAffected.map(({ browser }) => browser)).toEqual(['alpha']);
  });

  it('rejects mismatched cohorts, duplicate observations, sparse input and invalid weights', () => {
    const baseline = {
      requiredFeatures: ['css.grid'],
      targets: [targets[0]],
      before: [observation('alpha', '1.0', 'css.grid', 'supported')],
      after: [observation('alpha', '1.0', 'css.grid', 'supported')],
    };

    expect(() =>
      run({ ...baseline, after: [observation('beta', '2', 'css.grid', 'supported')] }),
    ).toThrow('invalid normalized input');
    expect(() => run({ ...baseline, before: [...baseline.before, ...baseline.before] })).toThrow(
      'invalid normalized input',
    );
    const sparse = new Array(1);
    expect(() => run({ ...baseline, before: sparse })).toThrow('invalid normalized input');
    expect(() => run({ ...baseline, targets: [{ ...targets[0], weight: 1.5 }] })).toThrow(
      'invalid normalized input',
    );
  });

  it('does not mutate caller observations', () => {
    const input = {
      requiredFeatures: ['css.grid'],
      targets: [targets[0]],
      before: [observation('alpha', '1.0', 'css.grid', 'supported')],
      after: [observation('alpha', '1.0', 'css.grid', 'unsupported')],
      tableRevision: 'support-pin-1',
    };
    const snapshot = structuredClone(input);

    run(input);

    expect(input).toEqual(snapshot);
  });
});
