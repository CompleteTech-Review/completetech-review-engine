import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { FormatJsArgument } from '../src/formatjs-placeholder-parity.js';
import {
  compareIcuSelectPluralCrossProduct,
  type IcuSelectPluralCrossProductDiagnostic,
  type IcuSelectPluralCrossProductInput,
} from '../src/icu-select-plural-cross-product.js';

type Label = Omit<IcuSelectPluralCrossProductDiagnostic, 'sourceLocation' | 'targetLocation'>;
type Example = {
  id: string;
  input: IcuSelectPluralCrossProductInput;
  expected: { status: 'checked' | 'inconclusive'; diagnostics: Label[] };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/icu-reachable-selector-pairs-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Example[] };

const defects = [
  'cardinal-swap',
  'mapped-few-misplaced',
  'exact-swap',
  'ordinal-move',
  'sibling-transfer',
];
const controls = ['sparse-reordered', 'mapped-few-restored', 'ordinal-exact-reordered'];
const inconclusive = ['unsupported-target', 'unavailable-source'];

// Discard parent paths but retain the multiplicity of every selector.
function inventory(args: readonly FormatJsArgument[]): string[] {
  return args
    .flatMap((arg) =>
      (arg.branches ?? []).flatMap((branch) => [
        JSON.stringify([arg.kind, arg.name, branch.selector]),
        ...inventory(branch.arguments),
      ]),
    )
    .sort();
}

function replay({ input }: Example) {
  const result = compareIcuSelectPluralCrossProduct(input);
  expect(result.evidenceLevel).toBe('static_tool');
  const diagnostics = result.diagnostics.map(
    ({ sourceLocation: _source, targetLocation: _target, ...label }) => label,
  );
  return { status: result.status, diagnostics };
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const tp = expected.length - remaining.length;
  return { tp, fp: actual.length - tp, fn: remaining.length };
}

describe('LocaleGuard reachable ICU pairs v1', () => {
  it('covers the exact case inventory', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [...defects, ...controls, ...inconclusive].sort(),
    );
  });

  it.each(corpus.cases)('$id matches its independent labels one to one', (example) => {
    const { id, input, expected } = example;
    const actual = replay(example);
    if (inconclusive.includes(id)) {
      expect(expected.status).toBe('inconclusive');
      expect(expected.diagnostics.map((d) => d.code)).toEqual([
        id === 'unsupported-target' ? 'unsupported-syntax' : 'syntax-unavailable',
      ]);
      expect(actual).toEqual(expected);
      return;
    }

    expect(expected.status).toBe('checked');
    expect(actual.status).toBe('checked');
    expect(input.requirements.length).toBeGreaterThan(0);
    for (const messageId of new Set(input.requirements.map((req) => req.messageId))) {
      const source = input.source.find((message) => message.id === messageId);
      const target = input.target.find((message) => message.id === messageId);
      expect(source?.status).toBe('parsed');
      expect(target?.status).toBe('parsed');
      const selectors = inventory(source?.arguments ?? []);
      expect(selectors.length).toBeGreaterThan(0);
      expect(inventory(target?.arguments ?? [])).toEqual(selectors);
    }

    if (controls.includes(id)) expect(expected.diagnostics).toEqual([]);
    else expect(expected.diagnostics.length).toBeGreaterThan(0);
    for (const label of expected.diagnostics) {
      expect(label).toMatchObject({
        code: 'missing-combination',
        messageId: expect.any(String),
        selectorPath: expect.any(Array),
        selectSelector: expect.any(String),
        pluralSelector: expect.any(String),
      });
    }
    expect(score(actual.diagnostics, expected.diagnostics)).toEqual({
      tp: expected.diagnostics.length,
      fp: 0,
      fn: 0,
    });
  });

  it('does not require the two unreachable pairs in the sparse control', () => {
    const example = corpus.cases.find((item) => item.id === 'sparse-reordered')!;
    for (const message of [...example.input.source, ...example.input.target]) {
      const pairs = message.arguments![0]!.branches!.flatMap((branch) =>
        branch.arguments[0]!.branches!.map((plural) => [branch.selector, plural.selector]),
      );
      expect(pairs).toHaveLength(4);
      expect(pairs).not.toContainEqual(['staff', 'few']);
      expect(pairs).not.toContainEqual(['other', 'one']);
    }
    expect(replay(example)).toEqual({ status: 'checked', diagnostics: [] });
  });

  it('measures missing pairs across checked cases, including clean controls', () => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    const measured = corpus.cases.filter((item) => item.expected.status === 'checked');
    for (const example of measured) {
      const actual = replay(example);
      expect(actual.status).toBe('checked');
      const counts = score(actual.diagnostics, example.expected.diagnostics);
      tp += counts.tp;
      fp += counts.fp;
      fn += counts.fn;
    }
    const metrics = {
      checked: measured.length,
      clean: measured.filter((item) => !item.expected.diagnostics.length).length,
      inconclusive: corpus.cases.length - measured.length,
      tp,
      fp,
      fn,
      precisionDenominator: tp + fp,
      recallDenominator: tp + fn,
      precision: tp + fp ? tp / (tp + fp) : null,
      recall: tp + fn ? tp / (tp + fn) : null,
    };
    console.info('ICU reachable pairs v1', metrics);
    expect(metrics).toEqual({
      checked: 8,
      clean: 3,
      inconclusive: 2,
      tp: 7,
      fp: 0,
      fn: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
  });

  it('charges a false positive and a miss for moving only the label to its sibling', () => {
    const example = corpus.cases.find((item) => item.id === 'sibling-transfer')!;
    const actual = replay(example).diagnostics;
    const labels = example.expected.diagnostics;
    const paths = example.input.requirements.map((req) => req.selectorPath);
    expect(paths).toContainEqual(['select:format=other']);
    expect(labels[0]!.selectorPath).toEqual(['select:format=compact']);
    const moved = { ...labels[0]!, selectorPath: ['select:format=other'] };
    expect(score(actual, [moved])).toEqual({ tp: 0, fp: 1, fn: 1 });
    expect(score([...actual, ...actual], labels)).toEqual({ tp: 1, fp: 1, fn: 0 });
  });
});
