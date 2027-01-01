import { describe, expect, it } from 'vitest';
import { buildDependencyManifestExchanges } from '../src/dependency-manifest-exchanges.js';
import type { DependencyReviewChange } from '../src/dependency-review-delta.js';

const binding = { repository: 'acme/service', baseSha: 'a'.repeat(40), headSha: 'b'.repeat(40) };
const a = 'apps/a/package.json';
const b = 'apps/b/package.json';
const c = 'apps/c/package.json';
const d = 'apps/d/package.json';
const alpha = {
  ecosystem: 'npm',
  packageName: '@scope/alpha',
  version: '1.0.0',
  source: 'registry',
};
const beta = { ...alpha, packageName: 'beta', source: 'lockfile' };
const gamma = { ...alpha, packageName: 'gamma', version: '2.0.0' };

function move(
  member: typeof alpha,
  from: string,
  to: string,
): [DependencyReviewChange, DependencyReviewChange] {
  return [
    { ...binding, ...member, action: 'removed', manifest: from },
    { ...binding, ...member, action: 'added', manifest: to },
  ];
}

const forward = move(alpha, a, b);
const backward = move(beta, b, a);
const analyze = (changes: readonly DependencyReviewChange[], complete = true) =>
  buildDependencyManifestExchanges(binding, { binding, complete, changes });

describe('dependency manifest exchanges', () => {
  it('retains the exact members in each direction and collapses replayed observations', () => {
    const changes = [...backward, ...move(gamma, a, b), ...forward, ...forward];
    const result = analyze(changes);
    expect(result).toEqual({
      binding,
      evidenceLevel: 'static_tool',
      status: 'complete',
      exchanges: [
        { leftManifest: a, rightManifest: b, leftToRight: [alpha, gamma], rightToLeft: [beta] },
      ],
    });
    expect(analyze([...changes].reverse())).toEqual(result);
    const pair = result.exchanges[0]!;
    for (const item of [
      result,
      result.binding,
      result.exchanges,
      pair,
      pair.leftToRight,
      pair.rightToLeft,
      ...pair.leftToRight,
      ...pair.rightToLeft,
    ]) {
      expect(Object.isFrozen(item)).toBe(true);
    }
  });

  it('sorts pairs by both paths even when the first observed member travels in reverse', () => {
    const delta = { ...alpha, packageName: 'delta' };
    const oldVersion = { ...alpha, packageName: 'shared', version: '2' };
    const newVersion = { ...oldVersion, version: '3' };
    const changes = [
      ...move(alpha, c, b),
      ...move(beta, b, c),
      ...move(gamma, a, c),
      ...move(delta, c, a),
      ...move(oldVersion, a, b),
      ...move(newVersion, b, a),
    ];
    const result = analyze(changes);
    expect(result.exchanges).toEqual([
      { leftManifest: a, rightManifest: b, leftToRight: [oldVersion], rightToLeft: [newVersion] },
      { leftManifest: a, rightManifest: c, leftToRight: [gamma], rightToLeft: [delta] },
      { leftManifest: b, rightManifest: c, leftToRight: [beta], rightToLeft: [alpha] },
    ]);
    expect(analyze([...changes].reverse())).toEqual(result);
  });

  it('ignores independent one-way moves, including cycles through a third manifest', () => {
    expect(analyze([...forward, ...move(beta, d, c)]).exchanges).toEqual([]);
    expect(analyze([...forward, ...move(beta, b, c), ...move(gamma, c, a)]).exchanges).toEqual([]);
  });

  it.each([
    { source: 'other' },
    { version: '1.0' },
    { ecosystem: 'NPM' },
    { packageName: '@scope/Alpha' },
  ])('requires an exact identity match when the addition changes %o', (difference) => {
    expect(analyze([forward[0], { ...forward[1], ...difference }, ...backward]).exchanges).toEqual(
      [],
    );
  });

  it('ignores same-path churn and unmatched observations', () => {
    expect(analyze([forward[0], backward[1], ...move(gamma, a, b)]).exchanges).toEqual([]);
    expect(analyze([...move(alpha, a, a), ...move(beta, b, b)]).exchanges).toEqual([]);
  });

  it.each([
    ['fanout', [{ ...forward[1], manifest: c }]],
    ['multiple removals', [{ ...forward[0], manifest: c }]],
    ['multiple origins and destinations', move(alpha, c, d)],
    ['same-path churn elsewhere', move(alpha, c, c)],
  ] as const)('excludes %s without losing an independent exchange', (_, extra) => {
    const changes = [...forward, ...backward, ...extra];
    expect(analyze(changes).exchanges).toEqual([]);
    expect(analyze([...changes, ...move(gamma, a, b)]).exchanges).toEqual([
      { leftManifest: a, rightManifest: b, leftToRight: [gamma], rightToLeft: [beta] },
    ]);
  });

  it('withholds exchanges from partial comparisons, even when both directions appear', () => {
    expect(analyze([])).toMatchObject({ status: 'complete', exchanges: [] });
    for (const changes of [[], [...forward, ...backward]]) {
      expect(analyze(changes, false)).toMatchObject({
        binding,
        status: 'inconclusive',
        exchanges: [],
      });
    }
  });

  it.each([
    { repository: 'other/service' },
    { baseSha: 'c'.repeat(40) },
    { headSha: 'd'.repeat(40) },
  ])('rejects a foreign binding in the envelope or a single change %o', (difference) => {
    const foreign = { ...binding, ...difference };
    expect(() =>
      buildDependencyManifestExchanges(binding, {
        binding: foreign,
        complete: true,
        changes: [...forward, ...backward],
      }),
    ).toThrow('invalid dependency review input');
    expect(() => analyze([...forward, ...backward, { ...forward[0], ...foreign }], false)).toThrow(
      'invalid dependency review input',
    );
  });

  it('rejects conflicting duplicates, unsafe paths and oversized input before grouping', () => {
    for (const invalid of [
      { ...forward[0], version: '2.0.0' },
      { ...forward[1], source: 'other' },
      { ...forward[0], manifest: '../package.json' },
      { ...forward[0], source: 'x'.repeat(513) },
    ]) {
      expect(() => analyze([...forward, ...backward, invalid])).toThrow(
        'invalid dependency review input',
      );
    }
    expect(() => analyze(Array<DependencyReviewChange>(10_001).fill(forward[0]))).toThrow(
      'invalid dependency review input',
    );
  });
});
