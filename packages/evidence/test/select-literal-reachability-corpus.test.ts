import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareIcuSelectUnreachableLiterals,
  type IcuSelectUnreachableLiteralDiagnostic,
  type IcuSelectUnreachableLiteralsInput,
} from '../src/icu-select-unreachable-literals.js';

type Label = Omit<IcuSelectUnreachableLiteralDiagnostic, 'sourceLocation' | 'targetLocation'>;
interface Case {
  id: string;
  input: IcuSelectUnreachableLiteralsInput;
  status: 'checked' | 'inconclusive';
  expected: Label[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/select-literal-reachability-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };

function observe(item: Case) {
  const result = compareIcuSelectUnreachableLiterals(item.input);
  expect(result.status, item.id).toBe(item.status);
  return result.diagnostics.map(
    ({ sourceLocation: _source, targetLocation: _target, ...label }) => label,
  );
}

// Consume labels within their own case, regardless of diagnostic or JSON key order.
function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('LocaleGuard select literal reachability corpus v1', () => {
  it('measures closed domains and checks unknown coverage separately', () => {
    expect(corpus.version).toBe(1);
    const checked = corpus.cases.filter((item) => item.status === 'checked');
    const unknown = corpus.cases.filter((item) => item.status === 'inconclusive');
    expect(corpus.cases).toHaveLength(10);
    expect(checked.map(({ id }) => id).sort()).toEqual([
      'expanded-domain',
      'intentional-fallback',
      'lost-explicit-translation',
      'misspelled-option',
      'nested-window',
      'sibling-delivery',
      'unreachable-before-expansion',
    ]);
    expect(unknown.map(({ id }) => id).sort()).toEqual([
      'ambiguous-domain',
      'missing-domain',
      'open-domain',
    ]);
    for (const item of unknown) {
      expect(item.expected).toMatchObject([{ code: 'unavailable-domain', reason: item.id }]);
      expect(observe(item), item.id).toStrictEqual(item.expected);
    }

    type CaseLabel = Label & { caseId: string };
    const expected: CaseLabel[] = [];
    const actual: CaseLabel[] = [];
    const clean: string[] = [];
    for (const item of checked) {
      const observations = observe(item);
      expect(score(item.expected, observations), item.id).toMatchObject({
        falsePositives: 0,
        misses: 0,
      });
      if (item.expected.length === 0) clean.push(item.id);
      const withCase = (label: Label) => ({ ...label, caseId: item.id });
      expected.push(...item.expected.map(withCase));
      actual.push(...observations.map(withCase));
    }
    expect(clean.sort()).toEqual(['expanded-domain', 'intentional-fallback']);
    for (const [code, count] of [
      ['unreachable-select-branch', 3],
      ['literal-falls-through-to-other', 4],
      ['total', 7],
    ] as const) {
      const include = (label: Label) => code === 'total' || label.code === code;
      const metrics = score(expected.filter(include), actual.filter(include));
      console.info(code, metrics);
      expect(metrics).toEqual({
        truePositives: count,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('penalizes a mislabelled literal and cannot reuse a label or observation', () => {
    const item = corpus.cases.find(({ id }) => id === 'misspelled-option')!;
    const actual = observe(item);
    const wrong = item.expected.map((label) =>
      label.code === 'unreachable-select-branch' ? { ...label, selector: 'priority' } : label,
    );
    expect(score(wrong, actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(score(item.expected, [...actual, actual[0]!])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    expect(score([...item.expected, item.expected[0]!], actual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });

  it('rejects the same argument and literal attributed to the wrong sibling', () => {
    const item = corpus.cases.find(({ id }) => id === 'sibling-delivery')!;
    const wrong = [{ ...item.expected[0]!, selectorPath: ['channel', 'sms', 'delivery'] }];
    expect(score(wrong, observe(item))).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
