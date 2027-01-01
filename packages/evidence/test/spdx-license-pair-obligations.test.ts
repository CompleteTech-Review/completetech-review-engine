import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { SpdxExpressionInventory } from '../src/spdx-expression-grouping.js';
import {
  compareSpdxLicensePairObligations,
  SPDX_LICENSE_PAIR_OBLIGATIONS_VERSION,
  type SpdxLicenseAtomPair,
} from '../src/spdx-license-pair-obligations.js';

const testDir = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(
  testDir,
  '../../../fixtures/evaluation/spdx-license-pair-obligations-v1.json',
);

interface EvaluationCase {
  readonly id: string;
  readonly description: string;
  readonly before: string;
  readonly after: string;
  readonly pair: SpdxLicenseAtomPair;
  readonly expectedCoupled: boolean;
}

interface EvaluationFixture {
  readonly version: number;
  readonly profile: string;
  readonly provenance: string;
  readonly cases: readonly EvaluationCase[];
}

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

function compare(before: string, after: string, pairs: readonly SpdxLicenseAtomPair[]) {
  return compareSpdxLicensePairObligations({
    before: inventory([row(before)]),
    after: inventory([row(after)]),
    pairs,
  });
}

// Exhaustive test oracle: expands every choice at OR nodes and unions all branches at AND nodes.
type SmallExpr =
  | { readonly kind: 'atom'; readonly atom: string }
  | { readonly kind: 'and' | 'or'; readonly left: SmallExpr; readonly right: SmallExpr };

function renderSmallExpr(expr: SmallExpr): string {
  if (expr.kind === 'atom') return expr.atom;
  return `(${renderSmallExpr(expr.left)} ${expr.kind.toUpperCase()} ${renderSmallExpr(expr.right)})`;
}

function expandAlternatives(expr: SmallExpr): Set<string>[] {
  if (expr.kind === 'atom') return [new Set([expr.atom])];
  const left = expandAlternatives(expr.left);
  const right = expandAlternatives(expr.right);
  if (expr.kind === 'or') return [...left, ...right];
  const combined: Set<string>[] = [];
  for (const l of left) {
    for (const r of right) {
      combined.push(new Set([...l, ...r]));
    }
  }
  return combined;
}

function oracleCoupling(before: SmallExpr, after: SmallExpr, pair: SpdxLicenseAtomPair): boolean {
  const beforeAlts = expandAlternatives(before);
  const afterAlts = expandAlternatives(after);
  const beforeWithout = beforeAlts.some((alt) => alt.has(pair.first) && !alt.has(pair.second));
  const afterFirst = afterAlts.some((alt) => alt.has(pair.first));
  const afterWithout = afterAlts.some((alt) => alt.has(pair.first) && !alt.has(pair.second));
  return beforeWithout && afterFirst && !afterWithout;
}

describe('compareSpdxLicensePairObligations', () => {
  it('detects coupling even when neither atom is globally mandatory', () => {
    const result = compare('MIT OR ISC', '(MIT AND ISC) OR Apache-2.0', [
      { first: 'MIT', second: 'ISC' },
      { first: 'ISC', second: 'MIT' },
    ]);
    expect(result.validatorVersion).toBe(SPDX_LICENSE_PAIR_OBLIGATIONS_VERSION);
    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.inconclusive).toEqual([]);
    expect(result.changes).toEqual([
      {
        name: 'pkg',
        version: '1',
        first: 'ISC',
        second: 'MIT',
        before: { firstPossible: true, firstWithoutSecondPossible: true },
        after: { firstPossible: true, firstWithoutSecondPossible: false },
      },
      {
        name: 'pkg',
        version: '1',
        first: 'MIT',
        second: 'ISC',
        before: { firstPossible: true, firstWithoutSecondPossible: true },
        after: { firstPossible: true, firstWithoutSecondPossible: false },
      },
    ]);
  });

  it('respects ordered pairs when only one direction becomes coupled', () => {
    const result = compare(
      '(MIT AND ISC) OR ISC OR Apache-2.0',
      '(MIT AND ISC) OR MIT OR Apache-2.0',
      [
        { first: 'MIT', second: 'ISC' },
        { first: 'ISC', second: 'MIT' },
      ],
    );
    expect(result.changes).toEqual([
      {
        name: 'pkg',
        version: '1',
        first: 'ISC',
        second: 'MIT',
        before: { firstPossible: true, firstWithoutSecondPossible: true },
        after: { firstPossible: true, firstWithoutSecondPossible: false },
      },
    ]);
  });

  it('distinguishes regrouping, reordering, repeated atoms, and absorption', () => {
    // Tightening regrouping reports a coupling change.
    expect(
      compare('MIT AND (ISC OR Apache-2.0)', '(MIT AND ISC) OR Apache-2.0', [
        { first: 'MIT', second: 'ISC' },
      ]).changes,
    ).toHaveLength(1);

    // Equivalent reordering and distributivity report no change.
    expect(
      compare('(MIT OR ISC) AND Apache-2.0', 'Apache-2.0 AND (ISC OR MIT)', [
        { first: 'MIT', second: 'ISC' },
      ]).changes,
    ).toEqual([]);
    expect(
      compare('MIT AND (ISC OR Apache-2.0)', '(MIT AND ISC) OR (MIT AND Apache-2.0)', [
        { first: 'MIT', second: 'ISC' },
      ]).changes,
    ).toEqual([]);

    // Repeated atoms and OR absorption do not hide standalone alternatives.
    expect(
      compare('MIT OR ISC', '(MIT AND MIT) OR (ISC AND ISC)', [{ first: 'MIT', second: 'ISC' }])
        .changes,
    ).toEqual([]);
    expect(
      compare('MIT OR ISC', 'MIT OR (MIT AND ISC)', [{ first: 'MIT', second: 'ISC' }]).changes,
    ).toEqual([]);
  });

  it('treats WITH expressions as indivisible atoms and distinguishes exception changes', () => {
    const cp = 'GPL-2.0-only WITH Classpath-exception-2.0';
    const llvm = 'GPL-2.0-only WITH LLVM-exception';

    // Switching exception does not couple MIT with the original WITH atom.
    expect(
      compare(`MIT OR ${cp}`, `(MIT AND ${llvm}) OR Apache-2.0`, [
        { first: 'MIT', second: cp },
        { first: 'MIT', second: 'GPL-2.0-only' },
      ]).changes,
    ).toEqual([]);

    // Switching exception couples MIT with the new WITH atom.
    expect(
      compare(`MIT OR ${cp}`, `(MIT AND ${llvm}) OR Apache-2.0`, [{ first: 'MIT', second: llvm }])
        .changes,
    ).toEqual([
      {
        name: 'pkg',
        version: '1',
        first: 'MIT',
        second: llvm,
        before: { firstPossible: true, firstWithoutSecondPossible: true },
        after: { firstPossible: true, firstWithoutSecondPossible: false },
      },
    ]);

    // Bare license paired with a different license is unaffected by WITH.
    expect(
      compare('MIT OR GPL-2.0-only', `(MIT AND ${cp}) OR Apache-2.0`, [
        { first: 'MIT', second: 'GPL-2.0-only' },
      ]).changes,
    ).toEqual([]);
  });

  it('reports no coupling change when the first or second atom is removed', () => {
    expect(
      compare('MIT OR ISC', 'Apache-2.0 AND ISC', [{ first: 'MIT', second: 'ISC' }]).changes,
    ).toEqual([]);
    expect(
      compare('MIT OR ISC', 'MIT AND Apache-2.0', [{ first: 'MIT', second: 'ISC' }]).changes,
    ).toEqual([]);
  });

  it('matches exact package identities, collapses duplicates, sorts deterministically, and preserves input', () => {
    const before = [
      row('MIT OR ISC', 'pkg', '2'),
      row('MIT OR ISC'),
      row('ISC OR MIT'),
      row('MIT OR Apache-2.0', 'Pkg'),
      row('MIT', 'old'),
      row('MIT', 'a:b', 'c'),
    ];
    const after = [
      row('ISC', 'new'),
      row('ISC', 'old', '2'),
      row('ISC', 'a', 'b:c'),
      row('(MIT AND ISC) OR Apache-2.0', 'pkg', '2'),
      row('(MIT AND ISC) OR BSD-3-Clause'),
      row('MIT AND ISC', 'Pkg'),
    ];
    const pairs: SpdxLicenseAtomPair[] = [
      { first: 'MIT', second: 'ISC' },
      { first: 'ISC', second: 'MIT' },
    ];
    const input = { before: inventory(before), after: inventory(after), pairs };
    const snapshot = structuredClone(input);
    const result = compareSpdxLicensePairObligations(input);
    expect(input).toEqual(snapshot);
    expect(result.unmatchedCount).toBe(5);
    expect(result.inconclusive).toEqual([]);
    expect(result.changes.map((c) => [c.name, c.version, c.first, c.second])).toEqual([
      ['Pkg', '1', 'MIT', 'ISC'],
      ['pkg', '1', 'ISC', 'MIT'],
      ['pkg', '1', 'MIT', 'ISC'],
      ['pkg', '2', 'ISC', 'MIT'],
      ['pkg', '2', 'MIT', 'ISC'],
    ]);
    expect(
      compareSpdxLicensePairObligations({
        before: inventory(before.toReversed()),
        after: inventory(after.toReversed()),
        pairs: pairs.toReversed(),
      }),
    ).toEqual(result);
  });

  it('handles incomplete inventories, conflicting rows, unknown identifiers, and unsupported syntax', () => {
    const executed = inventory([row('MIT')]);
    const pairs = [{ first: 'MIT', second: 'ISC' }];
    expect(compareSpdxLicensePairObligations({ after: executed, pairs })).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      changes: [],
      diagnostics: [{ code: 'missing-inventory', side: 'before' }],
    });
    expect(compareSpdxLicensePairObligations({ before: executed, pairs })).toMatchObject({
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      changes: [],
      diagnostics: [{ code: 'missing-inventory', side: 'after' }],
    });

    const mixed = compareSpdxLicensePairObligations({
      before: inventory([
        row('MIT OR ISC'),
        row('ISC OR Apache-2.0'),
        row('MIT', 'bad'),
        row('MIT', 'ok'),
      ]),
      after: inventory([
        row('MIT AND ISC'),
        row('MIT+', 'bad'),
        row('(MIT AND ISC) OR Apache-2.0', 'ok'),
      ]),
      pairs,
    });
    expect(mixed.changes.map((c) => c.name)).toEqual(['ok']);
    expect(mixed.inconclusive).toEqual([
      {
        name: 'bad',
        version: '1',
        diagnostics: [{ code: 'unsupported-expression', side: 'after' }],
      },
      {
        name: 'pkg',
        version: '1',
        diagnostics: [{ code: 'ambiguous-observation', side: 'before' }],
      },
    ]);

    const unknown = compareSpdxLicensePairObligations({
      before: inventory([row('MIT OR Unknown')]),
      after: inventory([row('MIT AND ISC WITH Unknown')]),
      pairs,
    });
    expect(unknown.changes).toEqual([]);
    expect(unknown.inconclusive).toEqual([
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

  it('uses the weaker provenance and ignores caller evidence claims on rows', () => {
    const claimed = { ...row('MIT OR ISC'), evidenceLevel: 'static_tool', origin: 'executed' };
    const executed = inventory([row('MIT AND ISC')]);
    const pairs = [{ first: 'MIT', second: 'ISC' }];
    for (const origin of ['caller_claimed', 'model_inferred'] as const) {
      const weak = inventory([claimed], origin);
      expect(
        compareSpdxLicensePairObligations({ before: weak, after: executed, pairs }).evidenceLevel,
      ).toBe('model_inferred');
      expect(
        compareSpdxLicensePairObligations({ before: executed, after: weak, pairs }).evidenceLevel,
      ).toBe('model_inferred');
    }
  });

  it('validates explicit ordered atom pairs strictly', () => {
    const inv = inventory([row('MIT')]);
    expect(() =>
      compareSpdxLicensePairObligations({
        before: inv,
        after: inv,
        pairs: [{ first: 'MIT', second: 'MIT' }],
      }),
    ).toThrow('invalid pairs');
    expect(() =>
      compareSpdxLicensePairObligations({
        before: inv,
        after: inv,
        pairs: [
          { first: 'MIT', second: 'ISC' },
          { first: 'MIT', second: 'ISC' },
        ],
      }),
    ).toThrow('invalid pairs');
    expect(() =>
      compareSpdxLicensePairObligations({
        before: inv,
        after: inv,
        pairs: [{ first: 'MIT+', second: 'ISC' }],
      }),
    ).toThrow('invalid pairs');
    expect(() =>
      compareSpdxLicensePairObligations({
        before: inv,
        after: inv,
        pairs: [{ first: 'GPL-2.0-only WITH', second: 'ISC' }],
      }),
    ).toThrow('invalid pairs');
    expect(() =>
      compareSpdxLicensePairObligations({
        before: inv,
        after: inv,
        pairs: Array.from({ length: 257 }, (_, i) => ({ first: `A${i}`, second: `B${i}` })),
      }),
    ).toThrow('invalid pairs');
    expect(compare('MIT OR ISC', 'MIT AND ISC', []).changes).toEqual([]);
  });

  it('evaluates many independent OR choices without expanding all alternatives', () => {
    const groups = Array.from({ length: 80 }, (_, i) => [`A${i}`, `B${i}`]);
    const base = groups.map((pair) => `(${pair.join(' OR ')})`).join(' AND ');
    const result = compareSpdxLicensePairObligations({
      before: {
        ...inventory([row(`MIT OR (${base})`)]),
        knownLicenses: [...groups.flat(), 'MIT', 'ISC', 'Apache-2.0'],
      },
      after: {
        ...inventory([row(`((${base}) AND MIT AND ISC) OR Apache-2.0`)]),
        knownLicenses: [...groups.flat(), 'MIT', 'ISC', 'Apache-2.0'],
      },
      pairs: [{ first: 'MIT', second: 'ISC' }],
    });
    expect(result.changes).toEqual([
      {
        name: 'pkg',
        version: '1',
        first: 'MIT',
        second: 'ISC',
        before: { firstPossible: true, firstWithoutSecondPossible: true },
        after: { firstPossible: true, firstWithoutSecondPossible: false },
      },
    ]);
  });

  it('matches an exhaustive alternative-expansion oracle on generated small trees', () => {
    const atoms = ['MIT', 'ISC', 'GPL-2.0-only WITH LLVM-exception'] as const;
    const level0: SmallExpr[] = atoms.map((atom) => ({ kind: 'atom', atom }));
    const level1: SmallExpr[] = [...level0];
    for (const left of level0) {
      for (const right of level0) {
        level1.push({ kind: 'and', left, right });
        level1.push({ kind: 'or', left, right });
      }
    }
    const orderedPairs: SpdxLicenseAtomPair[] = [];
    for (const first of atoms) {
      for (const second of atoms) {
        if (first !== second) orderedPairs.push({ first, second });
      }
    }

    // Representative sample of depth-2 trees paired with depth-1 trees keeps the test fast.
    const samples: SmallExpr[] = [...level1];
    for (let i = 0; i < level1.length; i += 4) {
      for (let j = 0; j < level0.length; j++) {
        samples.push({ kind: 'and', left: level1[i]!, right: level0[j]! });
        samples.push({ kind: 'or', left: level1[i]!, right: level0[j]! });
      }
    }

    for (let b = 0; b < samples.length; b += 2) {
      const beforeExpr = samples[b]!;
      const beforeText = renderSmallExpr(beforeExpr);
      for (let a = 0; a < samples.length; a += 3) {
        const afterExpr = samples[a]!;
        const afterText = renderSmallExpr(afterExpr);
        const result = compare(beforeText, afterText, orderedPairs);
        const detected = new Set(result.changes.map((c) => `${c.first} -> ${c.second}`));
        for (const pair of orderedPairs) {
          const expected = oracleCoupling(beforeExpr, afterExpr, pair);
          expect(
            detected.has(`${pair.first} -> ${pair.second}`),
            `${beforeText} => ${afterText} for ${pair.first} -> ${pair.second}`,
          ).toBe(expected);
        }
      }
    }
  });

  it('scores labeled structural examples from the evaluation fixture with perfect precision and recall', () => {
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as EvaluationFixture;
    expect(fixture.version).toBe(1);
    expect(fixture.profile).toBe('spdx-license-pair-obligations-v1');
    expect(fixture.cases.length).toBeGreaterThanOrEqual(12);

    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (const testCase of fixture.cases) {
      const result = compare(testCase.before, testCase.after, [testCase.pair]);
      expect(result.status, testCase.id).toBe('compared');
      expect(result.inconclusive, testCase.id).toEqual([]);
      const predicted = result.changes.length > 0;
      if (predicted && testCase.expectedCoupled) tp++;
      else if (predicted && !testCase.expectedCoupled) fp++;
      else if (!predicted && testCase.expectedCoupled) fn++;
      expect(predicted, testCase.id).toBe(testCase.expectedCoupled);
    }

    const precision = tp / (tp + fp);
    const recall = tp / (tp + fn);
    expect(tp).toBeGreaterThan(0);
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });
});
