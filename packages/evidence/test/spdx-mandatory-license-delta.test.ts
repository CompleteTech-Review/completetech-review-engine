import { describe, expect, it } from 'vitest';
import type { SpdxExpressionInventory } from '../src/spdx-expression-grouping.js';
import { compareSpdxMandatoryLicenseDelta } from '../src/spdx-mandatory-license-delta.js';

function row(expression: string, name = 'pkg', version = '1') {
  return { name, version, expression };
}

function inventory(
  observations: SpdxExpressionInventory['observations'],
  origin: SpdxExpressionInventory['provenance']['origin'] = 'executed',
): SpdxExpressionInventory {
  return {
    observations,
    knownLicenses: ['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', 'GPL-2.0-only'],
    knownExceptions: ['Classpath-exception-2.0', 'LLVM-exception'],
    provenance: { origin, tool: 'scancode', version: '32.0.0' },
  };
}

function compare(before: string, after: string) {
  return compareSpdxMandatoryLicenseDelta({
    before: inventory([row(before)]),
    after: inventory([row(after)]),
  });
}

describe('compareSpdxMandatoryLicenseDelta', () => {
  it('finds only the atom shared by all branches of a nested alternative', () => {
    const result = compare(
      'MIT OR ISC',
      '(MIT AND (ISC OR Apache-2.0)) OR (BSD-3-Clause AND MIT) OR (MIT AND ISC)',
    );
    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.changes).toEqual([
      {
        name: 'pkg',
        version: '1',
        beforeMandatory: [],
        afterMandatory: ['MIT'],
        newlyMandatory: ['MIT'],
      },
    ]);
  });

  it('unites conjuncts once and subtracts atoms already shared before', () => {
    const result = compare(
      'MIT AND ISC OR Apache-2.0 AND MIT',
      'MIT AND ISC AND (Apache-2.0 AND ISC)',
    );
    expect(result.changes).toEqual([
      {
        name: 'pkg',
        version: '1',
        beforeMandatory: ['MIT'],
        afterMandatory: ['Apache-2.0', 'ISC', 'MIT'],
        newlyMandatory: ['Apache-2.0', 'ISC'],
      },
    ]);
  });

  it.each([
    ['(MIT OR ISC) AND Apache-2.0', 'Apache-2.0 AND (ISC OR MIT)'],
    ['MIT AND (ISC OR Apache-2.0)', '(MIT AND ISC) OR (Apache-2.0 AND MIT)'],
    ['ISC AND MIT', 'MIT OR ISC'],
    ['MIT OR ISC', 'MIT AND ISC OR Apache-2.0'],
  ])('reports no additions from %s to %s', (before, after) => {
    const result = compare(before, after);
    expect(result.changes).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps each exception bound to its license and distinct from the bare atom', () => {
    const first = 'GPL-2.0-only WITH Classpath-exception-2.0';
    const second = 'GPL-2.0-only WITH LLVM-exception';
    expect(compare(first, second).changes).toEqual([
      {
        name: 'pkg',
        version: '1',
        beforeMandatory: [first],
        afterMandatory: [second],
        newlyMandatory: [second],
      },
    ]);
    expect(compare(`${first} OR ${second}`, 'GPL-2.0-only').changes[0]?.newlyMandatory).toEqual([
      'GPL-2.0-only',
    ]);
    expect(
      compare('GPL-2.0-only', `${first} AND MIT OR ${first} AND ISC`).changes[0]?.newlyMandatory,
    ).toEqual([first]);
    expect(compare('MIT OR ISC', `${second} OR MIT WITH LLVM-exception`).changes).toEqual([]);
  });

  it('matches exact retained identities, collapses equivalent rows, and sorts independently of input order', () => {
    const before = [
      row('MIT', 'pkg', '2'),
      row('MIT OR ISC'),
      row('ISC OR MIT'),
      row('MIT', 'Pkg'),
      row('MIT', 'old'),
      row('MIT', 'a:b', 'c'),
    ];
    const after = [
      row('ISC', 'new'),
      row('ISC', 'old', '2'),
      row('ISC', 'a', 'b:c'),
      row('ISC', 'pkg', '2'),
      row('MIT'),
      row('ISC', 'Pkg'),
    ];
    const input = { before: inventory(before), after: inventory(after) };
    const snapshot = structuredClone(input);
    const result = compareSpdxMandatoryLicenseDelta(input);
    expect(input).toEqual(snapshot);
    expect(result.unmatchedCount).toBe(5);
    expect(result.inconclusive).toEqual([]);
    expect(
      result.changes.map(({ name, version, newlyMandatory }) => [name, version, newlyMandatory]),
    ).toEqual([
      ['Pkg', '1', ['ISC']],
      ['pkg', '1', ['MIT']],
      ['pkg', '2', ['ISC']],
    ]);
    expect(
      compareSpdxMandatoryLicenseDelta({
        before: inventory(before.toReversed()),
        after: inventory(after.toReversed()),
      }),
    ).toEqual(result);
  });

  it('refuses conflicting observations even when their mandatory sets agree', () => {
    const result = compareSpdxMandatoryLicenseDelta({
      before: inventory([row('MIT OR ISC'), row('ISC OR Apache-2.0'), row('MIT', 'other')]),
      after: inventory([row('MIT'), row('BSD-3-Clause'), row('MIT AND ISC', 'other')]),
    });
    expect(result.changes.map((change) => change.name)).toEqual(['other']);
    expect(result.inconclusive).toEqual([
      {
        name: 'pkg',
        version: '1',
        diagnostics: [
          { code: 'ambiguous-observation', side: 'before' },
          { code: 'ambiguous-observation', side: 'after' },
        ],
      },
    ]);
  });

  it('never infers additions from unknown or unsupported branches on either side', () => {
    const result = compareSpdxMandatoryLicenseDelta({
      before: inventory([row('MIT OR Unknown'), row('MIT', 'bad')]),
      after: inventory([row('MIT AND ISC WITH Unknown'), row('ISC AND MIT+', 'bad')]),
    });
    expect(result.changes).toEqual([]);
    expect(result.inconclusive).toEqual([
      {
        name: 'bad',
        version: '1',
        diagnostics: [{ code: 'unsupported-expression', side: 'after' }],
      },
      {
        name: 'pkg',
        version: '1',
        diagnostics: [
          { code: 'unknown-identifier', side: 'before' },
          { code: 'unknown-identifier', side: 'after' },
        ],
      },
    ]);
  });

  it('uses the weaker provenance and ignores extra evidence claims in rows', () => {
    const claimed = { ...row('ISC'), evidenceLevel: 'static_tool', origin: 'executed' };
    const executed = inventory([row('MIT')]);
    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      const weak = inventory([claimed], origin);
      expect(
        compareSpdxMandatoryLicenseDelta({ before: weak, after: executed }).evidenceLevel,
      ).toBe('model_inferred');
      expect(
        compareSpdxMandatoryLicenseDelta({ before: executed, after: weak }).evidenceLevel,
      ).toBe('model_inferred');
    }
    expect(compareSpdxMandatoryLicenseDelta({ after: executed })).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      changes: [],
      diagnostics: [{ code: 'missing-inventory', side: 'before' }],
    });
  });

  it('handles many independent choices without expanding combinations', () => {
    const pairs = Array.from({ length: 80 }, (_, i) => [`A${i}`, `B${i}`]);
    const choices = pairs.map((pair) => `(${pair.join(' OR ')})`).join(' AND ');
    const result = compareSpdxMandatoryLicenseDelta({
      before: { ...inventory([row(choices)]), knownLicenses: pairs.flat() },
      after: {
        ...inventory([row(`${choices} AND Apache-2.0`)]),
        knownLicenses: [...pairs.flat(), 'Apache-2.0'],
      },
    });
    expect(result.changes[0]?.newlyMandatory).toEqual(['Apache-2.0']);
  });

  it('inherits catalog, observation and expression limits', () => {
    const before = inventory([row('MIT')]);
    expect(() =>
      compareSpdxMandatoryLicenseDelta({
        before,
        after: { ...before, knownLicenses: ['MIT', 'MIT'] },
      }),
    ).toThrow('invalid inventory');
    expect(() =>
      compareSpdxMandatoryLicenseDelta({
        before,
        after: inventory(Array(2001).fill(row('ISC'))),
      }),
    ).toThrow('invalid input');
    expect(compare('MIT', Array(257).fill('ISC').join(' AND ')).inconclusive).toHaveLength(1);
  });
});
