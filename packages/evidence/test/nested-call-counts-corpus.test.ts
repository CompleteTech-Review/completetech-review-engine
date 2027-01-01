import { readdirSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareI18nextNestingMultiplicity,
  type I18nextNestingCallFinding,
  type I18nextNestingMultiplicityInput,
  type I18nextNestingMultiplicityResult,
} from '../src/i18next-nesting-multiplicity.js';

interface Case {
  input: I18nextNestingMultiplicityInput;
  expected: I18nextNestingMultiplicityResult;
}

const directory = new URL(
  '../../../fixtures/evaluation/nested-call-counts-corpus-v1/',
  import.meta.url,
);
const ids = ['dynamic', 'incomplete-source', 'incomplete-target', 'preserved-de', 'swapped-fr'];

function load(id: string): Case {
  return JSON.parse(readFileSync(new URL(`${id}.json`, directory), 'utf8')) as Case;
}

// Ignore argument values here to check that even counts per referenced key stay fixed.
function references(calls: I18nextNestingMultiplicityInput['sourceCalls']) {
  return calls
    .map((call) => {
      if (call.kind && call.kind !== 'static') throw new Error('Expected a static reference');
      return JSON.stringify([
        call.message.namespace,
        call.message.keyPath,
        call.target.namespace,
        call.target.keyPath,
      ]);
    })
    .sort();
}

function isRegression({ status }: I18nextNestingCallFinding) {
  return status === 'dropped-call' || status === 'repeated-call' || status === 'added-call';
}

function score(
  actual: readonly I18nextNestingCallFinding[],
  labels: readonly I18nextNestingCallFinding[],
) {
  const remaining = labels.filter(isRegression);
  let truePositives = 0;
  let extras = 0;
  for (const finding of actual.filter(isRegression)) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index === -1) {
      extras++;
    } else {
      remaining.splice(index, 1);
      truePositives++;
    }
  }
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('LocaleGuard nested call counts corpus v1', () => {
  it('keeps the same English calls and the same reference counts in both translations', () => {
    expect(
      readdirSync(directory)
        .filter((name) => name.endsWith('.json'))
        .sort(),
    ).toEqual(ids.map((id) => `${id}.json`));
    const french = load('swapped-fr').input;
    const german = load('preserved-de').input;
    expect([french.sourceLocale, french.targetLocale, german.targetLocale]).toEqual([
      'en',
      'fr',
      'de',
    ]);
    expect(german.sourceCalls).toStrictEqual(french.sourceCalls);
    expect(references(french.targetCalls)).toEqual(references(french.sourceCalls));
    expect(references(german.targetCalls)).toEqual(references(french.sourceCalls));
  });

  it.each(ids)('matches all evidence for %s', (id) => {
    const { input, expected } = load(id);
    expect(compareI18nextNestingMultiplicity(input)).toStrictEqual(expected);
  });

  it('scores only definite regressions and accounts separately for controls and uncertainty', () => {
    const actual: I18nextNestingCallFinding[] = [];
    const labels: I18nextNestingCallFinding[] = [];
    const excluded: string[] = [];
    for (const id of ids) {
      const { input, expected } = load(id);
      const result = compareI18nextNestingMultiplicity(input);
      if (expected.status === 'unknown') {
        expect(result.findings.length).toBeGreaterThan(0);
        expect(result.findings.every(({ status }) => status === 'unknown')).toBe(true);
        excluded.push(id);
        continue;
      }
      actual.push(...result.findings);
      labels.push(...expected.findings);
    }
    const unchanged = actual.filter(({ status }) => status === 'unchanged').length;
    const metrics = score(actual, labels);
    console.info('Nested call regressions', { ...metrics, unchanged, excluded });
    expect(metrics).toEqual({ truePositives: 2, extras: 0, misses: 0, precision: 1, recall: 1 });
    expect(unchanged).toBe(6);
    expect(excluded).toEqual(['dynamic', 'incomplete-source', 'incomplete-target']);
  });

  it.each([
    { field: 'count', change: { observedCount: 3 } },
    {
      field: 'namespace',
      change: { target: { namespace: 'upgrade', keyPath: ['seat', 'label'] } },
    },
    {
      field: 'binding',
      change: {
        arguments: { seat: { row: 8, zone: 'A' }, style: 'short' },
        bindingId: '{"seat":{"row":8,"zone":"A"},"style":"short"}',
      },
    },
  ])('scores a wrong $field as one miss and one extra', ({ change }) => {
    const { input, expected } = load('swapped-fr');
    const { findings } = compareI18nextNestingMultiplicity(input);
    const wrong = expected.findings.map((label) =>
      label.status === 'repeated-call' ? { ...label, ...change } : label,
    );
    expect(score(findings, wrong)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('consumes a matching label only once', () => {
    const { input, expected } = load('swapped-fr');
    const { findings } = compareI18nextNestingMultiplicity(input);
    const repeated = findings.find(({ status }) => status === 'repeated-call')!;
    expect(score([repeated, repeated], expected.findings)).toMatchObject({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
  });
});
