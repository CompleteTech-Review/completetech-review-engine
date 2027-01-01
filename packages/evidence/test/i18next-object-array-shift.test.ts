import { describe, expect, it, vi } from 'vitest';
import {
  compareI18nextObjectArrayShift,
  type I18nextCallSite,
  type I18nextObjectArrayShiftInput,
} from '../src/i18next-object-array-shift.js';

const scope = { locale: 'fr-CA', namespace: 'checkout:steps' };
const site: I18nextCallSite = {
  ...scope,
  id: 'summary',
  sourceRef: 'summary.ts:9',
  containerPath: ['panel', 'steps'],
  expectedContainer: 'array',
  readPath: [],
};

function example(
  before: unknown = ['private before'],
  after: unknown = { '0': 'private after' },
  callSites: I18nextCallSite[] = [site],
): I18nextObjectArrayShiftInput {
  const snapshot = (steps: unknown, file: string) => ({
    resources: [
      { ...scope, tree: { panel: { steps } }, file, complete: true, fallbackComplete: true },
    ],
    callSites,
  });
  return { before: snapshot(before, 'old.json'), after: snapshot(after, 'new.json') };
}

const refs = {
  ...site,
  beforeSourceRef: site.sourceRef,
  beforeFile: 'old.json',
  afterFile: 'new.json',
};

describe('retained i18next sequence consumers', () => {
  it('reports a lost array return at a moved call site without exposing resource values', () => {
    const input = example();
    const result = compareI18nextObjectArrayShift({
      ...input,
      after: { ...input.after, callSites: [{ ...site, sourceRef: 'summary.ts:20' }] },
    });
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      diagnostics: [{ ...refs, sourceRef: 'summary.ts:20', code: 'array-to-object' }],
      textualLookups: [],
      inconclusive: [],
    });
  });

  it('separates an index contract from a textual scalar that still resolves through either shape', () => {
    const calls: I18nextCallSite[] = [
      { ...site, id: 'text', expectedContainer: 'either', readPath: ['0', 'title'] },
      { ...site, id: 'index', readPath: [0, 'title'] },
    ];
    const input = example(
      [{ title: 'private before' }],
      { '0': { title: 'private after' } },
      calls,
    );
    const result = compareI18nextObjectArrayShift(input);
    expect(result.diagnostics).toEqual([{ ...refs, ...calls[1], code: 'array-to-object' }]);
    expect(result.textualLookups).toEqual([{ ...refs, ...calls[0], status: 'preserved' }]);
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('detects object requirements in reverse and distinguishes a lost textual member', () => {
    const result = compareI18nextObjectArrayShift(
      example(
        { '2': 'old' },
        ['new'],
        [
          { ...site, expectedContainer: 'object', readPath: ['2'] },
          { ...site, id: 'text', expectedContainer: 'either', readPath: ['2'] },
        ],
      ),
    );
    expect(result.diagnostics).toMatchObject([{ code: 'object-to-array', readPath: ['2'] }]);
    expect(result.textualLookups).toMatchObject([{ status: 'lost', readPath: ['2'] }]);
  });

  it('distinguishes an object return from a preserved textual lookup on the new array', () => {
    const result = compareI18nextObjectArrayShift(
      example(
        { '0': 'old' },
        ['new'],
        [
          { ...site, expectedContainer: 'object' },
          { ...site, id: 'text', expectedContainer: 'either', readPath: ['0'] },
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      { ...refs, expectedContainer: 'object', code: 'object-to-array' },
    ]);
    expect(result.textualLookups).toMatchObject([{ id: 'text', status: 'preserved' }]);
  });

  it('keeps literal keys, nested array indices, namespaces and locale identities separate', () => {
    const call = { ...site, containerPath: ['panel.steps', 0, ''] };
    const { before, after } = example();
    const old = { ...before.resources[0]!, tree: { 'panel.steps': [{ '': ['old'] }] } };
    const next = { ...after.resources[0]!, tree: { 'panel.steps': [{ '': { '0': 'new' } }] } };
    const scopes = [scope, { ...scope, namespace: 'checkout' }, { ...scope, locale: 'fr' }];
    const callSites = scopes.map((key) => ({ ...call, ...key }));
    const result = compareI18nextObjectArrayShift({
      before: { resources: scopes.map((key) => ({ ...old, ...key })), callSites },
      after: {
        resources: [next, ...scopes.slice(1).map((key) => ({ ...old, ...key }))],
        callSites,
      },
    });
    expect(result.diagnostics).toEqual([{ ...refs, ...call, code: 'array-to-object' }]);
    expect(result.inconclusive).toEqual([]);
  });

  it('preserves numeric property spelling and never treats an object key as an array index', () => {
    const calls = [
      { ...site, id: 'literal', containerPath: ['panel', 'steps', '01'] },
      { ...site, id: 'canonical', containerPath: ['panel', 'steps', '1'] },
      { ...site, id: 'index', containerPath: ['panel', 'steps', 1] },
    ];
    const input = example(
      { '01': ['old'], '1': ['old'] },
      { '01': ['new'], '1': { '0': 'new' } },
      calls,
    );
    expect(compareI18nextObjectArrayShift(input).diagnostics).toEqual([
      { ...refs, ...calls[1], code: 'array-to-object' },
    ]);
  });

  it('does not infer a sequence from numeric-looking or mixed properties', () => {
    for (const value of [
      {},
      { '01': 'a' },
      { '-1': 'b' },
      { '1.0': 'c' },
      { '4294967295': 'd' },
      { '0': 'e', length: 'f' },
      { title: 'g' },
      'scalar',
    ]) {
      expect(compareI18nextObjectArrayShift(example(['old'], value)).diagnostics).toEqual([]);
    }
    const input = example({ '0': 'old' }, { '0': 'new' }, [
      { ...site, expectedContainer: 'object', readPath: ['0'] },
    ]);
    expect(compareI18nextObjectArrayShift(input).diagnostics).toEqual([]);
  });

  it('ignores coordinated migrations, removed, new, retargeted and already unsatisfied reads', () => {
    const input = example(['old'], { '0': 'new' }, [
      site,
      { ...site, id: 'removed' },
      { ...site, id: 'wrong-kind', expectedContainer: 'object' },
      { ...site, id: 'revised', readPath: [0] },
      { ...site, id: 'moved' },
      { ...site, id: 'absent', readPath: [1] },
    ]);
    const result = compareI18nextObjectArrayShift({
      ...input,
      after: {
        ...input.after,
        callSites: [
          { ...site, expectedContainer: 'object' },
          { ...site, id: 'added' },
          { ...site, id: 'wrong-kind', expectedContainer: 'object' },
          { ...site, id: 'revised', readPath: [1] },
          { ...site, id: 'moved', containerPath: ['steps'] },
          { ...site, id: 'absent', readPath: [1] },
        ],
      },
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('does not guess fallbacks or combine missing and incomplete inventories with confirmed shifts', () => {
    const { before, after } = example();
    const callSites = ['fr', 'fr-CA', 'fr-FR', 'fr-BE'].map((locale) => ({ ...site, locale }));
    const result = compareI18nextObjectArrayShift({
      before: {
        callSites,
        resources: callSites.map(({ locale }) => ({ ...before.resources[0]!, locale })),
      },
      after: {
        callSites,
        resources: [
          { ...after.resources[0]!, locale: 'fr' },
          { ...after.resources[0]!, fallbackComplete: false },
          { ...after.resources[0]!, locale: 'fr-BE', complete: false },
        ],
      },
    });
    expect(result.diagnostics.map((item) => item.locale)).toEqual(['fr']);
    expect(result.inconclusive.map(({ locale, reason }) => [locale, reason])).toEqual([
      ['fr-BE', 'incomplete-inventory'],
      ['fr-CA', 'incomplete-fallback'],
      ['fr-FR', 'missing-inventory'],
    ]);
  });

  it('withholds textual outcomes when earlier fallback evidence is partial', () => {
    const { before, after } = example(undefined, undefined, [
      { ...site, expectedContainer: 'either', readPath: ['0'] },
    ]);
    const result = compareI18nextObjectArrayShift({
      before: { ...before, resources: [{ ...before.resources[0]!, fallbackComplete: false }] },
      after,
    });
    expect(result.textualLookups).toEqual([]);
    expect(result.inconclusive).toMatchObject([{ reason: 'incomplete-fallback', ...scope }]);
  });

  it('orders separate consumers deterministically without changing the input', () => {
    const calls = [
      { ...site, id: 'z' },
      { ...site, id: 'a' },
    ];
    const input = example(undefined, undefined, calls);
    const original = structuredClone(input);
    const result = compareI18nextObjectArrayShift(input);
    expect(input).toEqual(original);
    expect(result.diagnostics.map(({ id }) => id)).toEqual(['a', 'z']);
    expect(result).toEqual(
      compareI18nextObjectArrayShift(example(undefined, undefined, calls.toReversed())),
    );
  });
});

describe('bounded decoded inputs', () => {
  it('requires unambiguous, explicitly typed paths and container expectations', () => {
    for (const change of [
      { expectedContainer: undefined },
      { expectedContainer: 'either' },
      { containerPath: 'panel.steps' },
      { containerPath: [] },
      { containerPath: ['panel', -1] },
      { readPath: ['0'] },
      { expectedContainer: 'object', readPath: [0] },
      { readPath: [0.5] },
      { readPath: [-0] },
      { readPath: [4294967295] },
      { readPath: Array(1) },
      { sourceRef: '' },
    ]) {
      const call = { ...site, ...change } as I18nextCallSite;
      expect(() => compareI18nextObjectArrayShift(example(undefined, undefined, [call]))).toThrow();
    }
  });

  it('rejects duplicate identities, including in incomplete inputs', () => {
    const { before, after } = example();
    const resource = { ...after.resources[0]!, complete: false };
    expect(() =>
      compareI18nextObjectArrayShift({
        before,
        after: { ...after, resources: [resource, resource] },
      }),
    ).toThrow();
    expect(() =>
      compareI18nextObjectArrayShift({
        before: { ...before, callSites: [site, site] },
        after,
      }),
    ).toThrow();
  });

  it('rejects accessors without running them, sparse and decorated arrays, cycles and aliases', () => {
    const get = vi.fn(() => 'private');
    const getter = Object.defineProperty([], '0', { enumerable: true, get });
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    const shared = {};
    for (const invalid of [
      getter,
      Array(2),
      Object.assign(['a'], { extra: 'b' }),
      cyclic,
      [shared, shared],
      { [Symbol()]: 'x' },
      new Date(),
      [42],
      null,
    ]) {
      expect(() => compareI18nextObjectArrayShift(example(invalid))).toThrow();
    }
    const input = example();
    Object.defineProperty(input.after.callSites, '0', { get });
    expect(() => compareI18nextObjectArrayShift(input)).toThrow();
    expect(get).not.toHaveBeenCalled();
  });

  it('bounds aggregate path characters even when all sites address the same container', () => {
    const calls = Array.from({ length: 1001 }, (_, i) => ({
      ...site,
      id: String(i),
      containerPath: ['x'.repeat(1000)],
    }));
    expect(() => compareI18nextObjectArrayShift(example(undefined, undefined, calls))).toThrow(
      'resource limit',
    );
  });

  it('enforces tree, label, path and collection budgets before comparison', () => {
    for (const invalid of [
      Array(20_000).fill('x'),
      'x'.repeat(100_001),
      Array(11).fill('x'.repeat(100_000)),
      Array.from({ length: 32 }).reduce<unknown>((tree) => [tree], 'x'),
      { ['x'.repeat(1025)]: 'old' },
    ]) {
      expect(() => compareI18nextObjectArrayShift(example(invalid))).toThrow();
    }
    const { before, after } = example();
    for (const change of [
      { resources: Array(513).fill(before.resources[0]) },
      { callSites: Array(5001).fill(site) },
      { callSites: [{ ...site, locale: 'x'.repeat(257) }] },
      { callSites: [{ ...site, containerPath: Array(33).fill('x') }] },
      { callSites: [{ ...site, containerPath: ['x'.repeat(1025)] }] },
    ]) {
      expect(() =>
        compareI18nextObjectArrayShift({ before: { ...before, ...change }, after }),
      ).toThrow();
    }
  });
});
