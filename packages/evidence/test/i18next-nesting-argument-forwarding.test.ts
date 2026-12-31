import { describe, expect, it } from 'vitest';
import {
  compareI18nextNestingArgumentForwarding as compare,
  I18NEXT_NESTING_ARGUMENT_FORWARDING_LIMITS as limits,
  type I18nextForwardingEdge,
  type I18nextForwardingKey,
  type I18nextForwardingRevision,
} from '../src/i18next-nesting-argument-forwarding.js';

const key = (name: string, namespace = 'common', locale = 'en'): I18nextForwardingKey => ({
  locale,
  namespace,
  keyPath: [name],
});
const root = key('page');
const middle = key('summary');
const leaf = key('welcome');
const forward = (source: string) => ({ kind: 'forward' as const, source });
const literal = { kind: 'literal' } as const;
const dynamic = { kind: 'dynamic' } as const;
const call = (
  from: I18nextForwardingKey,
  to: I18nextForwardingKey,
  args: Record<string, ReturnType<typeof forward> | typeof literal>,
  callId = 'main',
): I18nextForwardingEdge => ({ from, to, callId, options: { kind: 'static', arguments: args } });

const first = call(root, middle, { user: forward('account') });
const last = call(middle, leaf, { name: forward('user') });
const lost = call(root, middle, {});
const revision = (edges = [first, last], inputs = ['account']): I18nextForwardingRevision => ({
  roots: [{ key: root, inputs }],
  requirements: [{ key: leaf, argument: 'name' }],
  edges,
});
const base = revision();

describe('i18next nesting argument forwarding', () => {
  it('finds a lost intermediate source despite the unchanged leaf option', () => {
    const head = revision([lost, last]);
    expect(compare({ base, head })).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      newlyBroken: [
        {
          reason: 'missing-binding',
          witness: [
            { key: root, baseArgument: 'account', headArgument: null },
            { key: middle, callId: 'main', baseArgument: 'user', headArgument: 'user' },
            { key: leaf, callId: 'main', baseArgument: 'name', headArgument: 'name' },
          ],
        },
      ],
      inconclusive: [],
    });
    expect(compare({ base: head, head }).newlyBroken).toEqual([]);
    expect(compare({ base: head, head: base }).newlyBroken).toEqual([]);
  });

  it('follows renames through every hop to a supplied input and identifies a missing input', () => {
    const extra = key('panel');
    const edges = [
      call(root, extra, { owner: forward('customer') }),
      call(extra, middle, { user: forward('owner') }),
      last,
    ];
    const before = revision(edges, ['customer']);
    const renamed = [call(root, extra, { owner: forward('account') }), ...edges.slice(1)];
    expect(compare({ base: before, head: revision(renamed) }).newlyBroken).toEqual([]);
    const result = compare({ base: before, head: revision(renamed, ['user', 'name']) });
    expect(result.newlyBroken).toHaveLength(1);
    expect(result.newlyBroken[0]?.reason).toBe('missing-input');
    expect(result.newlyBroken[0]?.witness.map((step) => step.headArgument)).toEqual([
      'account',
      'owner',
      'user',
      'name',
    ]);
  });

  it('stops at literals and never includes message text, literal values or unrelated options', () => {
    const value = { ...literal, value: 'private literal' };
    const decorated = { ...middle, translation: 'private text' };
    const supplied = revision([call(root, decorated, { user: value, unused: value }), last], []);
    expect(compare({ base, head: supplied }).newlyBroken).toEqual([]);
    const result = compare({ base: supplied, head: revision([call(root, decorated, {}), last]) });
    expect(result.newlyBroken).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/private|unused/);
    const local = revision([{ ...first, options: dynamic }, call(middle, leaf, { name: literal })]);
    expect(compare({ base, head: local })).toMatchObject({ newlyBroken: [], inconclusive: [] });
  });

  it('keeps shared leaves, parallel calls and independent roots separate in stable order', () => {
    const other = key('other');
    const roots = [...base.roots, { key: other, inputs: ['account'] }];
    const branch = call(other, middle, { user: forward('account') });
    const sibling = call(root, middle, { user: literal }, 'other-call');
    const before = { ...base, roots, edges: [first, last, sibling, branch] };
    const head = { ...before, edges: [lost, last, sibling, call(other, middle, {})] };
    const result = compare({ base: before, head });
    expect(result.newlyBroken.map(({ witness }) => [witness[0]?.key, witness[1]?.callId])).toEqual([
      [other, 'main'],
      [root, 'main'],
    ]);
    const reverse = (rev: typeof before) => ({
      ...rev,
      roots: rev.roots.toReversed(),
      edges: rev.edges.toReversed(),
    });
    expect(compare({ base: reverse(before), head: reverse(head) })).toEqual(result);
  });

  it('isolates two different callers sharing a leaf and checks each required name', () => {
    const other = key('receipt');
    const direct = call(root, other, { alias: literal }, 'receipt');
    const shared = call(other, leaf, { name: forward('alias'), date: literal });
    const both = call(middle, leaf, { name: forward('user'), date: literal });
    const requirements = [...base.requirements, { key: leaf, argument: 'date' }];
    const before = { ...base, requirements, edges: [first, direct, shared, both] };
    const head = { ...before, edges: [lost, direct, shared, both] };
    const result = compare({ base: before, head });
    expect(result.newlyBroken).toHaveLength(1);
    expect(result.newlyBroken[0]?.witness.map((step) => step.key)).toEqual([root, middle, leaf]);
    expect(result.newlyBroken[0]?.witness.at(-1)?.headArgument).toBe('name');
    expect(
      compare({ base: before, head: { ...head, requirements: requirements.toReversed() } }),
    ).toEqual(result);
  });

  it('matches exact locale, namespace, path segments, call site and required argument', () => {
    const nested = { ...leaf, keyPath: ['a', 'b'] };
    const targets = [
      leaf,
      key('welcome', 'admin'),
      key('welcome', 'common', 'fr'),
      nested,
      key('a.b'),
    ];
    const requirements = targets.map((key) => ({ key, argument: 'name' }));
    const calls = targets.map((target, i) =>
      call(middle, target, { name: forward('user') }, String(i)),
    );
    const before = { ...base, requirements, edges: [first, ...calls] };
    const head = { ...before, edges: [lost, ...calls] };
    const result = compare({ base: before, head });
    expect(result.newlyBroken.map(({ witness }) => witness.at(-1)?.key)).toEqual(targets);
    for (const target of targets.slice(1)) {
      const changed = { ...head, edges: [lost, { ...last, to: target }] };
      expect(compare({ base, head: changed }).newlyBroken).toEqual([]);
    }
    expect(
      compare({ base, head: revision([lost, { ...last, callId: 'new' }]) }).newlyBroken,
    ).toEqual([]);
    expect(
      compare({ base: { ...base, requirements: [] }, head: revision([lost, last]) }).newlyBroken,
    ).toEqual([]);
    expect(compare({ base, head: revision([first, call(middle, leaf, {})]) }).newlyBroken).toEqual(
      [],
    );
  });

  it('marks dynamic options on either side inconclusive and stops cycles locally', () => {
    const uncertain = revision([{ ...first, options: dynamic }, last]);
    for (const pair of [
      { base, head: uncertain },
      { base: uncertain, head: revision([lost, last]) },
    ]) {
      expect(compare(pair)).toMatchObject({
        newlyBroken: [],
        inconclusive: [{ reason: 'dynamic-options' }],
      });
    }
    const back = call(middle, root, {}, 'back');
    const result = compare({
      base: revision([first, last, back]),
      head: revision([lost, last, back]),
    });
    expect(result.inconclusive.map((item) => item.reason)).toEqual(['cycle']);
    expect(result.newlyBroken).toHaveLength(1);
  });

  it('bounds deep paths and rejects excessive branching even without requirements', () => {
    const keys = Array.from({ length: limits.maxDepth + 2 }, (_, i) => key(String(i)));
    const edges = keys.slice(1).map((to, i) => call(keys[i]!, to, {}));
    const deep = { roots: [{ key: keys[0]!, inputs: [] }], edges, requirements: [] };
    const result = compare({ base: deep, head: deep });
    expect(result.inconclusive[0]?.reason).toBe('depth-limit');
    expect(result.inconclusive[0]?.witness.length).toBeLessThanOrEqual(limits.maxDepth + 1);
    const wide = {
      ...deep,
      edges: edges.slice(0, 16).flatMap((edge) => [edge, { ...edge, callId: 'twice' }]),
    };
    expect(() => compare({ base: wide, head: wide })).toThrow('resource limit');
  });

  it('bounds the combined findings and inconclusive diagnostics', () => {
    const edges = Array.from({ length: limits.maxDiagnostics }, (_, i) => ({
      ...first,
      callId: String(i),
    }));
    const before = revision([...edges, last]);
    const broken = edges.map((edge) => ({ ...lost, callId: edge.callId }));
    expect(compare({ base: before, head: revision([...broken, last]) }).newlyBroken).toHaveLength(
      limits.maxDiagnostics,
    );
    const extra = { ...first, callId: 'unknown' };
    expect(() =>
      compare({
        base: revision([...before.edges, extra]),
        head: revision([...broken, last, { ...extra, options: dynamic }]),
      }),
    ).toThrow('resource limit');
  });

  it('bounds all bindings even when a graph is unreachable', () => {
    const args = Object.fromEntries(
      Array.from({ length: limits.maxArguments }, (_, i) => [String(i), literal]),
    );
    const count = Math.floor(limits.maxBindings / limits.maxArguments) + 1;
    const edges = Array.from({ length: count }, (_, i) => call(root, middle, args, String(i)));
    expect(() => compare({ base, head: { ...revision(edges), roots: [] } })).toThrow(
      'resource limit',
    );
  });

  it('rejects ambiguous, malformed, sparse and oversized observations without invoking getters', () => {
    let read = false;
    const args = {
      get user() {
        read = true;
        return literal;
      },
    };
    for (const head of [
      revision([first, first]),
      { ...base, roots: [...base.roots, ...base.roots] },
      { ...base, requirements: [...base.requirements, ...base.requirements] },
      revision([call(root, middle, args)]),
      revision([call(root, middle, { user: forward(' ') })]),
      revision(new Array<I18nextForwardingEdge>(1)),
      revision(new Array<I18nextForwardingEdge>(limits.maxEdges + 1).fill(first)),
      revision([{ ...first, options: { kind: 'unknown' } }] as unknown as I18nextForwardingEdge[]),
    ])
      expect(() => compare({ base, head })).toThrow();
    expect(read).toBe(false);
  });
});
