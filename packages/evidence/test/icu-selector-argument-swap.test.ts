import { describe, expect, it } from 'vitest';
import { FORMATJS_PARITY_LIMITS as limits } from '../src/formatjs-placeholder-parity.js';
import {
  compareIcuSelectorArgumentSwap,
  type IcuSelectorArgument,
  type IcuSelectorObservation,
} from '../src/icu-selector-argument-swap.js';

const location = (file: string, line = 1) => ({ file, line, column: 2 });
const sourceLocation = location('messages/en.json');
const targetLocation = location('messages/fr.json');
const message = (
  args: readonly IcuSelectorArgument[],
  loc = sourceLocation,
): IcuSelectorObservation => ({
  id: 'notice',
  status: 'parsed',
  location: loc,
  arguments: args,
});
const compare = (source: IcuSelectorArgument[], target: IcuSelectorArgument[]) =>
  compareIcuSelectorArgumentSwap({
    source: message(source),
    target: message(target, targetLocation),
  });
const branch = (selector: string, ...args: IcuSelectorArgument[]) => ({
  selector,
  arguments: args,
});
const site = (
  siteId: string,
  name: string,
  kind = 'select',
  ...branches: ReturnType<typeof branch>[]
): IcuSelectorArgument => ({
  siteId,
  name,
  kind,
  branches: branches.length ? branches : [branch('other')],
});
const plain = (name: string): IcuSelectorArgument => ({ name, kind: 'argument' });

describe('ICU selector argument swaps', () => {
  it('locates a reciprocal exchange of two same-kind selectors under a renamed ancestor once', () => {
    const tree = (outer: string, inner: string, file: string, line: number) => ({
      ...site(
        'route',
        outer,
        'select',
        branch('staff', {
          ...site('detail', inner),
          location: location(file, line + 1),
        }),
        branch('other'),
      ),
      location: location(file, line),
    });
    const result = compare(
      [tree('audience', 'role', sourceLocation.file, 3)],
      [tree('role', 'audience', targetLocation.file, 8)],
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        {
          code: 'selector-argument-swap',
          messageId: 'notice',
          sourceLocation,
          targetLocation,
          sites: [
            {
              siteId: 'route',
              kind: 'select',
              branchPath: [],
              sourceArgument: 'audience',
              targetArgument: 'role',
              sourceLocation: location(sourceLocation.file, 3),
              targetLocation: location(targetLocation.file, 8),
            },
            {
              siteId: 'detail',
              kind: 'select',
              branchPath: [{ siteId: 'route', kind: 'select', selector: 'staff' }],
              sourceArgument: 'role',
              targetArgument: 'audience',
              sourceLocation: location(sourceLocation.file, 4),
              targetLocation: location(targetLocation.file, 9),
            },
          ],
        },
      ],
    });
  });

  it('identifies both branches of a swap at the same structural role despite another use of a name', () => {
    const tree = (staff: string, guest: string) =>
      site(
        'route',
        'audience',
        'select',
        branch('staff', site('total', staff, 'plural')),
        branch('guest', site('total', guest, 'plural')),
        branch('other', site('total', 'guests', 'plural')),
      );
    const result = compare([tree('staffers', 'guests')], [tree('guests', 'staffers')]);
    expect(result).toMatchObject({
      status: 'checked',
      diagnostics: [
        {
          code: 'selector-argument-swap',
          sites: [
            {
              sourceArgument: 'guests',
              targetArgument: 'staffers',
              branchPath: [{ selector: 'guest' }],
              sourceLocation,
              targetLocation,
            },
            {
              sourceArgument: 'staffers',
              targetArgument: 'guests',
              branchPath: [{ selector: 'staff' }],
              sourceLocation,
              targetLocation,
            },
          ],
        },
      ],
    });
  });

  it('keeps independent same-name pairs branch-local and orders them deterministically', () => {
    const tree = (swap: boolean, reverse: boolean) => {
      const branches = ['a=b', 'a'].map((label) => {
        const children = [
          site('first', swap ? 'b' : 'a', 'plural'),
          site('second', swap ? 'a' : 'b', 'selectordinal'),
        ];
        return branch(label, ...(reverse ? children.reverse() : children));
      });
      return site('route', 'audience', 'select', ...(reverse ? branches.reverse() : branches));
    };
    const result = compare([tree(false, false)], [tree(true, true)]);
    expect(result).toMatchObject({
      status: 'checked',
      diagnostics: ['a', 'a=b'].map((selector) => ({
        code: 'selector-argument-swap',
        sites: [
          { siteId: 'first', branchPath: [{ selector }] },
          { siteId: 'second', branchPath: [{ selector }] },
        ],
      })),
    });
    expect(compare([tree(false, true)], [tree(true, false)])).toEqual(result);
  });

  it('keeps opposite exchanges within their own exact numeric branches', () => {
    const pair = (a: string, b: string) => [site('from', a), site('to', b)];
    const tree = (a: string, b: string) =>
      site(
        'quantity',
        'count',
        'plural',
        branch('=0', ...pair(a, b)),
        branch('=1', ...pair(b, a)),
        branch('other'),
      );
    expect(compare([tree('sender', 'recipient')], [tree('recipient', 'sender')])).toMatchObject({
      status: 'checked',
      diagnostics: ['=0', '=1'].map((selector) => ({
        code: 'selector-argument-swap',
        sites: [
          { siteId: 'from', branchPath: [{ selector }] },
          { siteId: 'to', branchPath: [{ selector }] },
        ],
      })),
    });
  });

  it('ignores prose arguments and equivalent selector siblings that move with their IDs', () => {
    const first = site('first', 'a', 'plural', branch('one'), branch('other'));
    const second = site('second', 'b', 'plural', branch('one'), branch('other'));
    const source = [plain('a'), first, plain('b'), second];
    const target = [
      second,
      plain('b'),
      { ...first, branches: [branch('other'), branch('few')] },
      plain('a'),
    ];
    const original = structuredClone({ source, target });
    expect(compare(source, target)).toMatchObject({ status: 'checked', diagnostics: [] });
    expect({ source, target }).toEqual(original);
  });

  it('does not combine inverse edits in unrelated branch scopes', () => {
    const tree = (a: string, b: string) =>
      site(
        'root',
        'route',
        'select',
        branch('left', site('left-role', a)),
        branch('right', site('right-role', b)),
      );
    expect(compare([tree('a', 'b')], [tree('b', 'a')])).toMatchObject({
      status: 'checked',
      diagnostics: [],
    });
  });

  it('does not turn a copy, a rename, a three-cycle or a prose reference into a swap', () => {
    const tree = (a: string, b: string, c: string) => [
      site('x', a),
      site('y', b),
      site('z', c),
      plain(b),
    ];
    for (const target of [tree('b', 'b', 'c'), tree('d', 'b', 'c'), tree('b', 'c', 'a')]) {
      expect(compare(tree('a', 'b', 'c'), target)).toMatchObject({
        status: 'checked',
        diagnostics: [],
      });
    }
  });

  it.each(['plural', 'selectordinal'])(
    'preserves exact numeric %s branches verbatim across multiple levels',
    (kind) => {
      const tree = (outer: string, inner: string, key: string) =>
        site(
          'total',
          outer,
          kind,
          branch(key, site('middle', 'role', 'select', branch('other', site('next', inner, kind)))),
          branch('other'),
        );
      const source = [tree('a', 'b', '=0.0')];
      expect(compare(source, [tree('b', 'a', '=0.0')])).toMatchObject({
        status: 'checked',
        diagnostics: [
          {
            code: 'selector-argument-swap',
            sites: [
              { siteId: 'total' },
              {
                branchPath: [
                  { siteId: 'total', kind, selector: '=0.0' },
                  { siteId: 'middle', selector: 'other' },
                ],
              },
            ],
          },
        ],
      });
      for (const key of ['=0', 'zero']) {
        expect(compare(source, [tree('b', 'a', key)])).toMatchObject({
          status: 'inconclusive',
          diagnostics: [{ code: 'uncertain-comparison' }],
        });
      }
    },
  );

  it('does not infer matches under plural categories, even with the same label', () => {
    const tree = (a: string, b: string) =>
      site('total', a, 'plural', branch('one', site('child', b)));
    expect(compare([tree('a', 'b')], [tree('b', 'a')])).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'uncertain-comparison' }],
    });
  });

  it('declines missing, duplicate, changed or unpaired structural identities and ambiguous inverses', () => {
    const source = [site('x', 'a'), site('y', 'b')];
    const unknown = { kind: 'select', name: 'a', branches: [branch('other')] };
    for (const target of [
      [site('x', 'b'), unknown],
      [site('x', 'b'), site('x', 'a')],
      [site('x', 'b'), site('z', 'a')],
      [site('x', 'b')],
      [site('x', 'b'), site('y', 'a', 'plural')],
      [site('x', 'b', 'select', branch('other'), branch('other')), site('y', 'a')],
    ]) {
      expect(compare(source, target)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'uncertain-comparison' }],
      });
      expect(compare(target, source)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'uncertain-comparison' }],
      });
    }
    expect(
      compare([...source, site('z', 'b')], [site('x', 'b'), site('y', 'a'), site('z', 'a')]),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'uncertain-comparison' }] });
  });

  it('keeps unavailable and unsupported syntax inconclusive without leaking parser data', () => {
    for (const status of ['unavailable', 'unsupported'] as const) {
      const result = compareIcuSelectorArgumentSwap({
        source: message([]),
        target: { id: 'notice', status, location: targetLocation, reason: 'private message body' },
      });
      expect(result).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'static_tool',
        diagnostics: [
          {
            code: status === 'unavailable' ? 'syntax-unavailable' : 'unsupported-syntax',
            messageId: 'notice',
            sourceLocation,
            targetLocation,
          },
        ],
      });
      expect(JSON.stringify(result)).not.toContain('private message body');
    }
    for (const arg of [
      site('x', 'a', 'custom'),
      site('x', 'a', 'argument'),
      { kind: 'plural', name: 'a' },
    ]) {
      expect(compare([arg], [])).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'unsupported-syntax' }],
      });
    }
  });

  it('rejects mismatched messages, malformed locations, trees and site IDs', () => {
    for (const target of [
      { ...message([]), id: 'different' },
      message([], location('messages/fr.json', 0)),
      message(Array<IcuSelectorArgument>(1)),
      message([site('', 'a')]),
      message([
        { ...site('x', 'a'), branches: [{ selector: 'other', arguments: null }] },
      ] as unknown as IcuSelectorArgument[]),
    ]) {
      expect(() => compareIcuSelectorArgumentSwap({ source: message([]), target })).toThrow(
        'invalid input',
      );
    }
  });

  it('does not report the first reciprocal change when a later branch cannot be matched', () => {
    const tree = (x: string, y: string, key: string) =>
      site(
        'route',
        'choice',
        'select',
        branch('a', site('x', x), site('y', y)),
        branch('b', site(key, 'z')),
      );
    expect(compare([tree('a', 'b', 'known')], [tree('b', 'a', 'unpaired')])).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'uncertain-comparison', reason: 'unmatched-structure' }],
    });
  });

  it('bounds distinct names and total argument nodes across branches', () => {
    const wide = (count: number, distinct: boolean) => {
      const branches = [];
      for (let start = 0; start < count; start += limits.maxArgumentsPerNode) {
        const size = Math.min(limits.maxArgumentsPerNode, count - start);
        branches.push(
          branch(
            String(start),
            ...Array.from({ length: size }, (_, i) => plain(distinct ? String(start + i) : 'a')),
          ),
        );
      }
      return [site('root', 'name', 'select', ...branches)];
    };
    expect(() => compare(wide(limits.maxDistinctArgumentsPerMessage, true), [])).toThrow(
      'resource limit',
    );
    expect(() => compare([], wide(limits.maxNodesPerInventory, false))).toThrow('resource limit');
  });

  it('allows the diagnostic limit and refuses one exchange beyond it', () => {
    function inventory(reverse: boolean, pairs: number) {
      const branches = [];
      for (let start = 0; start < pairs; start += limits.maxArgumentsPerNode / 2) {
        const size = Math.min(limits.maxArgumentsPerNode / 2, pairs - start);
        const sites = Array.from({ length: size }, (_, i) => [
          site('x' + i, reverse ? 'b' + i : 'a' + i),
          site('y' + i, reverse ? 'a' + i : 'b' + i),
        ]);
        branches.push(branch(String(start), ...sites.flat()));
      }
      return [site('root', 'route', 'select', ...branches)];
    }
    const run = (pairs: number) =>
      compare(inventory(false, pairs), inventory(true, pairs)).diagnostics.length;
    expect(run(limits.maxDiagnostics)).toBe(limits.maxDiagnostics);
    expect(() => run(limits.maxDiagnostics + 1)).toThrow('resource limit');
  });

  it('enforces depth, breadth, character and metadata bounds before comparing', () => {
    let deep = plain('leaf');
    for (let i = 0; i < limits.maxNestingDepth; i++)
      deep = site('id', 'a', 'select', branch('other', deep));
    expect(compare([deep], [deep]).status).toBe('checked');
    const longName = 'x'.repeat(limits.maxArgumentNameLength);
    for (const args of [
      [site('root', 'a', 'select', branch('other', deep))],
      Array.from({ length: limits.maxArgumentsPerNode + 1 }, () => plain('a')),
      [
        site(
          'id',
          'a',
          'select',
          ...Array.from({ length: limits.maxBranchesPerArgument + 1 }, (_, i) => branch(String(i))),
        ),
      ],
      [site(longName + 'x', 'a')],
      [site('id', 'a', 'select', branch('x'.repeat(limits.maxSelectorLength + 1)))],
      Array.from({ length: limits.maxArgumentsPerNode }, () => plain(longName)),
    ])
      expect(() => compare([], args)).toThrow('resource limit');
  });
});
