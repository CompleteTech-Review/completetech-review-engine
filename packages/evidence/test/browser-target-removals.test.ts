import { describe, expect, it } from 'vitest';
import { findBrowserTargetRemovals } from '../src/browser-target-removals.js';

const target = (browser: string, version: string) => ({ browser, version });
const snapshot = (
  sourceRevision: string,
  resolverDataRevision: string,
  targets: ReturnType<typeof target>[],
) => ({
  complete: true,
  sourceRevision,
  resolverDataRevision,
  targets,
});
const run = (value: unknown) => findBrowserTargetRemovals(value as never);

describe('browser target removals', () => {
  it('compares required exact browser/version identities and separates omissions, drops, and restorations', () => {
    const requiredTargets = [
      target('chrome', '120'),
      target('chrome', '121'),
      target('ios_saf', '17.2'),
      target('and_chr', '120'),
      target('firefox', '115'),
    ];
    const result = run({
      requiredTargets,
      before: snapshot('src-before', 'caniuse-1', [
        target('chrome', '120'),
        target('chrome', '121'),
        target('ios_saf', '17.2'),
        target('firefox', '115'),
      ]),
      after: snapshot('src-after', 'caniuse-2', [
        target('chrome', '120'),
        target('chrome', '121'),
        target('and_chr', '120'),
        target('firefox', '115'),
      ]),
    });

    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      before: { sourceRevision: 'src-before', resolverDataRevision: 'caniuse-1' },
      after: { sourceRevision: 'src-after', resolverDataRevision: 'caniuse-2' },
      evidenceLevel: 'static_tool',
    });
    expect(result.preExistingOmissions).toEqual([]);
    expect(result.newlyDropped).toEqual([target('ios_saf', '17.2')]);
    expect(result.restored).toEqual([target('and_chr', '120')]);
  });

  it('separates a requirement omitted from both complete resolutions from a newly dropped version', () => {
    const result = run({
      requiredTargets: [target('chrome', '120'), target('chrome', '121'), target('firefox', '115')],
      before: snapshot('same-source', 'data-1', [
        target('chrome', '120'),
        target('firefox', '115'),
      ]),
      after: snapshot('same-source', 'data-1', [target('chrome', '120')]),
    });

    expect(result.preExistingOmissions).toEqual([target('chrome', '121')]);
    expect(result.newlyDropped).toEqual([target('firefox', '115')]);
    expect(result.restored).toEqual([]);
  });

  it('does not attribute resolver-data-only changes to a source revision change', () => {
    const result = run({
      requiredTargets: [target('chrome', '120')],
      before: snapshot('same-source', 'data-1', [target('chrome', '120')]),
      after: snapshot('same-source', 'data-2', []),
    });

    expect(result.provenance.before).toEqual({
      sourceRevision: 'same-source',
      resolverDataRevision: 'data-1',
    });
    expect(result.provenance.after).toEqual({
      sourceRevision: 'same-source',
      resolverDataRevision: 'data-2',
    });
    expect(result.newlyDropped).toEqual([target('chrome', '120')]);
  });

  it('is independent of target ordering and duplicate identical tuples', () => {
    const result = run({
      requiredTargets: [target('chrome', '120'), target('chrome', '120')],
      before: snapshot('r1', 'd1', [target('chrome', '120'), target('chrome', '120')]),
      after: snapshot('r2', 'd2', [target('chrome', '120')]),
    });

    expect(result.preExistingOmissions).toEqual([]);
    expect(result.newlyDropped).toEqual([]);
    expect(result.restored).toEqual([]);
  });

  it('keeps browser names and version strings distinct without coercion', () => {
    const result = run({
      requiredTargets: [
        target('chrome', '120'),
        target('and_chr', '120'),
        target('chrome', '120.0'),
      ],
      before: snapshot('r1', 'd1', [target('chrome', '120'), target('and_chr', '120')]),
      after: snapshot('r2', 'd2', [target('chrome', '120.0'), target('and_chr', '120')]),
    });

    expect(result.newlyDropped).toEqual([target('chrome', '120')]);
    expect(result.restored).toEqual([target('chrome', '120.0')]);
  });

  it('rejects incomplete resolutions and invalid or excessive identities', () => {
    expect(() =>
      run({
        requiredTargets: [target('chrome', '120')],
        before: { ...snapshot('r1', 'd1', []), complete: false },
        after: snapshot('r2', 'd2', []),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        requiredTargets: [target('chrome', '120')],
        before: snapshot('r1', 'd1', [target('chrome', '120')]),
        after: {
          ...snapshot('r2', 'd2', []),
          targets: [{ browser: 'chrome', version: 120 }],
        },
      }),
    ).toThrow('invalid normalized input');
  });
});
