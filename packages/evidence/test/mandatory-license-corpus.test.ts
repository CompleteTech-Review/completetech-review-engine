import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareSpdxMandatoryLicenseDelta } from '../src/spdx-mandatory-license-delta.js';

interface Component {
  name: string;
  version: string;
  before: string;
  after: string;
}

interface Label {
  name: string;
  version: string;
  atom: string;
}

interface CorpusCase {
  id: string;
  components: Component[];
  expected: Label[];
}

const fixture = new URL(
  '../../../fixtures/evaluation/mandatory-license-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  id: string;
  knownLicenses: string[];
  knownExceptions: string[];
  cases: CorpusCase[];
};

// V1 fully parenthesizes each binary operation. A WITH pair stays in one token.
// Expand these tiny expressions without the production parser or its set rules.
function alternatives(expression: string): string[][] {
  const tokens = expression.split(/(\(|\)| AND | OR )/).filter(Boolean);
  let index = 0;

  function read(): string[][] {
    const token = tokens[index++];
    if (token !== '(') {
      if (!token || !/^[\w.-]+(?: WITH [\w.-]+)?$/.test(token)) throw new Error(expression);
      return [[token]];
    }
    const left = read();
    const operator = tokens[index++];
    const right = read();
    if (tokens[index++] !== ')') throw new Error(expression);
    const count = operator === ' OR ' ? left.length + right.length : left.length * right.length;
    if (count > 4) throw new Error('V1 fixtures allow at most four alternatives per expression');
    if (operator === ' OR ') return [...left, ...right];
    if (operator === ' AND ') return left.flatMap((a) => right.map((b) => [...a, ...b]));
    throw new Error(expression);
  }

  const result = read();
  if (index !== tokens.length) throw new Error(expression);
  return result;
}

function mandatory(expression: string): string[] {
  const choices = alternatives(expression);
  return [...new Set(choices.flat())]
    .filter((atom) => choices.every((row) => row.includes(atom)))
    .sort();
}

function labels(components: Component[]): Label[] {
  return components.flatMap(({ name, version, before, after }) => {
    const previous = mandatory(before);
    return mandatory(after)
      .filter((atom) => !previous.includes(atom))
      .map((atom) => ({ name, version, atom }));
  });
}

function inventory(components: Component[], side: 'before' | 'after') {
  return {
    observations: components.map((component) => ({
      name: component.name,
      version: component.version,
      expression: component[side],
    })),
    knownLicenses: corpus.knownLicenses,
    knownExceptions: corpus.knownExceptions,
    provenance: { origin: 'caller_claimed' as const, tool: 'synthetic', version: '1' },
  };
}

function replay({ id, components }: CorpusCase): Label[] {
  const result = compareSpdxMandatoryLicenseDelta({
    before: inventory(components, 'before'),
    after: inventory(components, 'after'),
  });
  expect(result, id).toMatchObject({
    status: 'compared',
    evidenceLevel: 'model_inferred',
    unmatchedCount: 0,
    diagnostics: [],
    inconclusive: [],
  });
  return result.changes.flatMap(({ name, version, newlyMandatory }) => {
    expect(newlyMandatory.length, id).toBeGreaterThan(0);
    return newlyMandatory.map((atom) => ({ name, version, atom }));
  });
}

function score(actual: Label[], expected: Label[]) {
  const remaining = [...expected];
  for (const { name, version, atom } of actual) {
    const index = remaining.findIndex(
      (label) => label.name === name && label.version === version && label.atom === atom,
    );
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('PolicyAudit mandatory license corpus v1', () => {
  it('enumerates the full product of choices and preserves repeated branches', () => {
    const product = corpus.cases.find(({ id }) => id === 'two-additions')!;
    expect(alternatives(product.components[0]!.before)).toEqual([
      ['MIT', 'Apache-2.0'],
      ['MIT', 'BSD-3-Clause'],
      ['ISC', 'Apache-2.0'],
      ['ISC', 'BSD-3-Clause'],
    ]);
    const unchanged = corpus.cases.find(({ id }) => id === 'clean-unchanged')!;
    expect(alternatives(unchanged.components[0]!.after)).toEqual([
      ['ISC', 'MIT'],
      ['ISC', 'MIT'],
      ['ISC', 'Apache-2.0'],
    ]);
  });

  it('scores each PR independently against its enumerated additions', () => {
    expect(corpus.id).toBe('mandatory-license-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'move-mit',
      'bind-exception',
      'two-additions',
      'clean-regrouping',
      'clean-unchanged',
      'repair',
    ]);
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    for (const item of corpus.cases) {
      expect(item.components.length, item.id).toBeGreaterThan(0);
      const expected = labels(item.components);
      expect(expected, item.id).toEqual(item.expected);
      if (item.id.startsWith('clean-')) expect(expected, item.id).toEqual([]);
      const measured = score(replay(item), expected);
      expect(measured, item.id).toMatchObject({ extras: 0, misses: 0 });
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }
    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('Mandatory license atoms', { ...totals, precision, recall });
    expect({ ...totals, precision, recall }).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('moves MIT between retained versions and repairs the seeded head', () => {
    const seeded = corpus.cases.find(({ id }) => id === 'move-mit')!;
    const repair = corpus.cases.find(({ id }) => id === 'repair')!;
    expect(inventory(repair.components, 'before')).toEqual(inventory(seeded.components, 'after'));
    const requirements = (item: CorpusCase, side: 'before' | 'after') =>
      item.components.map((component) => mandatory(component[side]));
    expect(requirements(seeded, 'before')).toEqual([[], ['MIT']]);
    expect(requirements(seeded, 'after')).toEqual([['MIT'], []]);
    expect(requirements(repair, 'after')).toEqual([[], []]);
    expect(replay(repair)).toEqual([]);
  });

  it('counts a bare license, a different exception or a misplaced atom as an extra and a miss', () => {
    const item = corpus.cases.find(({ id }) => id === 'bind-exception')!;
    const expected = labels(item.components);
    const bound = replay(item)[0]!;
    expect(bound.atom).toBe('GPL-2.0-only WITH Classpath-exception-2.0');
    for (const change of [
      { atom: 'GPL-2.0-only' },
      { atom: 'GPL-2.0-only WITH GCC-exception-2.0' },
      { name: 'reed-tools' },
      { version: '9.0.0' },
    ]) {
      expect(score([{ ...bound, ...change }], expected)).toEqual({
        truePositives: 0,
        extras: 1,
        misses: 1,
      });
    }
    expect(score([bound, bound], expected)).toEqual({ truePositives: 1, extras: 1, misses: 0 });
  });
});
