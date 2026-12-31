import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { inspectModelOutputBranchOverlaps } from '../src/model-output-branch-overlap.js';

type Scalar = string | number | boolean | null;
type Witness = Record<string, Scalar>;
type Branch = {
  type: 'object';
  additionalProperties: false;
  properties: Record<string, { type: string; enum: Scalar[] }>;
  required: string[];
};
type Pair = {
  firstBranch: number;
  secondBranch: number;
  kind: 'partial-overlap' | 'duplicate';
};
type Label = Pair & { witness: Witness };
type Finding = Pair & { caseId: string };
type SupportedCase = {
  id: string;
  category: 'defect' | 'clean';
  schema: { oneOf: Branch[] };
  expected: Label[];
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/branch-intersection-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: number;
  cases: SupportedCase[];
  unsupported: { id: string; schema: unknown }[];
};

// Build every object each branch accepts. Only declared keys can appear,
// and optional keys can also be absent.
function enumerate(branch: Branch): Witness[] {
  expect(branch.type).toBe('object');
  expect(branch.additionalProperties).toBe(false);
  for (const name of branch.required) expect(Object.hasOwn(branch.properties, name)).toBe(true);
  let objects: Witness[] = [{}];
  for (const [name, domain] of Object.entries(branch.properties)) {
    const values = domain.enum.filter((value) => {
      if (domain.type === 'null') return value === null;
      if (domain.type === 'integer') return Number.isInteger(value);
      return typeof value === domain.type;
    });
    expect(values).toEqual(domain.enum);
    expect(values.length).toBeGreaterThan(0);
    const present = objects.flatMap((obj) => values.map((value) => ({ ...obj, [name]: value })));
    objects = branch.required.includes(name) ? present : [...objects, ...present];
  }
  return objects;
}

function score(expected: Finding[], observed: Finding[]) {
  const unmatched = [...expected];
  for (const finding of observed) {
    const index = unmatched.findIndex(
      (label) =>
        label.caseId === finding.caseId &&
        label.firstBranch === finding.firstBranch &&
        label.secondBranch === finding.secondBranch &&
        label.kind === finding.kind,
    );
    if (index !== -1) unmatched.splice(index, 1);
  }
  const hits = expected.length - unmatched.length;
  return {
    hits,
    extras: observed.length - hits,
    misses: unmatched.length,
    precision: observed.length ? hits / observed.length : null,
    recall: expected.length ? hits / expected.length : null,
  };
}

describe('ModelGuard branch intersection corpus v1', () => {
  it.each(corpus.cases)('checks every pair and minimal witness by enumeration in $id', (item) => {
    const domains = item.schema.oneOf.map(enumerate);
    expect(domains.length).toBeGreaterThanOrEqual(2);
    if (item.id === 'optional-only') {
      expect(item.expected.map((label) => label.witness)).toEqual([{}]);
    }
    let overlaps = 0;
    for (const [i, left] of domains.entries()) {
      for (const [j, right] of domains.entries()) {
        if (i >= j) continue;
        const common = left.filter((a) => right.some((b) => isDeepStrictEqual(a, b)));
        const labels = item.expected.filter((l) => l.firstBranch === i && l.secondBranch === j);
        if (!common.length) {
          expect(labels).toEqual([]);
          continue;
        }
        overlaps++;
        expect(labels).toHaveLength(1);
        const label = labels[0]!;
        expect(common).toContainEqual(label.witness);
        expect(Object.keys(label.witness)).toHaveLength(
          Math.min(...common.map((obj) => Object.keys(obj).length)),
        );
        const equal = common.length === left.length && common.length === right.length;
        expect(label.kind).toBe(equal ? 'duplicate' : 'partial-overlap');
      }
    }
    expect(item.expected).toHaveLength(overlaps);
    expect(item.category).toBe(overlaps ? 'defect' : 'clean');
  });

  it('separates the original discriminator pair by removing its only shared value', () => {
    const original = corpus.cases.find((c) => c.id === 'shared-discriminator')!;
    const repair = corpus.cases.find((c) => c.id === 'separated-discriminators')!;
    expect(original.expected.map((l) => l.witness)).toEqual([{ kind: 'credit' }]);
    const revised = structuredClone(original.schema);
    const kinds = revised.oneOf[1]!.properties.kind!;
    kinds.enum = kinds.enum.filter((value) => value !== 'credit');
    expect(repair.schema).toEqual(revised);
    expect(repair.expected).toEqual([]);
  });

  it('remaps both indices and retains each category and witness after reordering', () => {
    const original = corpus.cases.find((c) => c.id === 'mixed-pairs')!;
    const reordered = corpus.cases.find((c) => c.id === 'reordered-pairs')!;
    const order = [3, 2, 0, 1];
    expect(reordered.schema.oneOf).toEqual(order.map((i) => original.schema.oneOf[i]));
    const remapped = original.expected.map(({ firstBranch, secondBranch, ...rest }) => {
      const a = order.indexOf(firstBranch);
      const b = order.indexOf(secondBranch);
      return { ...rest, firstBranch: Math.min(a, b), secondBranch: Math.max(a, b) };
    });
    expect(reordered.expected).toHaveLength(remapped.length);
    expect(reordered.expected).toEqual(expect.arrayContaining(remapped));
  });

  it('scores findings once per case, branch pair and category', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((c) => c.id)).toEqual([
      'shared-discriminator',
      'separated-discriminators',
      'exclusive-required-keys',
      'incompatible-required-values',
      'optional-only',
      'mixed-pairs',
      'reordered-pairs',
    ]);
    const expected: Finding[] = [];
    const observed: Finding[] = [];
    for (const { id, schema, expected: labels } of corpus.cases) {
      const result = inspectModelOutputBranchOverlaps(schema);
      expect(result.status, id).toBe('complete');
      expect(result.evidenceLevel, id).toBe('model_inferred');
      for (const label of labels) expected.push({ caseId: id, ...label });
      for (const diagnostic of result.diagnostics) {
        if (diagnostic.code !== 'overlapping-branches') throw new Error(id);
        const { firstBranch, secondBranch, kind } = diagnostic;
        observed.push({ caseId: id, firstBranch, secondBranch, kind });
        const label = labels.find(
          (l) => l.firstBranch === firstBranch && l.secondBranch === secondBranch,
        );
        expect(label, id).toBeDefined();
        expect(diagnostic, id).toStrictEqual({
          code: 'overlapping-branches',
          firstBranch,
          secondBranch,
          kind: label!.kind,
          witnessProperties: Object.keys(label!.witness).sort(),
          evidenceLevel: 'model_inferred',
        });
      }
    }
    expect(score(expected, observed)).toEqual({
      hits: 8,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    for (const kind of ['duplicate', 'partial-overlap']) {
      const select = (f: Finding) => f.kind === kind;
      expect(score(expected.filter(select), observed.filter(select))).toEqual({
        hits: kind === 'duplicate' ? 2 : 6,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('penalizes a stale index, wrong category, wrong case and repeated observation', () => {
    const pair: Finding = {
      caseId: 'mixed-pairs',
      firstBranch: 0,
      secondBranch: 2,
      kind: 'duplicate',
    };
    for (const wrong of [
      { secondBranch: 1 },
      { firstBranch: 1 },
      { kind: 'partial-overlap' as const },
      { caseId: 'reordered-pairs' },
    ]) {
      expect(score([pair], [{ ...pair, ...wrong }])).toEqual({
        hits: 0,
        extras: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
    expect(score([pair], [pair, pair])).toEqual({
      hits: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('keeps unsupported schemas inconclusive without leaking partial findings', () => {
    expect(corpus.unsupported.map((c) => c.id)).toEqual(['open-third-branch', 'missing-enum']);
    for (const { id, schema } of corpus.unsupported) {
      const result = inspectModelOutputBranchOverlaps(schema);
      expect(result.status, id).toBe('inconclusive');
      expect(result.evidenceLevel, id).toBe('model_inferred');
      expect(result.diagnostics, id).toStrictEqual([
        { code: 'inconclusive', evidenceLevel: 'model_inferred' },
      ]);
    }
  });
});
