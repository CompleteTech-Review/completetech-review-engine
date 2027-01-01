import { describe, expect, it } from 'vitest';
import {
  compareDocRedirectCycleImpact,
  type DocRedirectCycleRevision,
} from '../src/doc-redirect-cycle-impact.js';

const revision = (
  options: {
    redirects?: { from: string; to: string }[];
    links?: { sourcePath: string; line: number; destination: string; sourceRoute: string }[];
    complete?: boolean;
  } = {},
): DocRedirectCycleRevision => {
  const links = options.links ?? [];
  const routes = new Map<string, string>();
  for (const link of links) routes.set(link.sourceRoute, link.sourcePath);
  for (const item of options.redirects ?? []) routes.set(item.from, `${item.from}.md`);
  const files = [...new Set(routes.values())].map((path) => ({ path, anchors: [] }));
  return {
    complete: options.complete ?? true,
    files,
    routes: [...routes].map(([route, filePath]) => ({ route, filePath })),
    redirects: options.redirects ?? [],
    links,
  };
};
const link = (sourcePath: string, line: number, destination: string, sourceRoute = sourcePath) => ({
  sourcePath,
  line,
  destination,
  sourceRoute,
});
const compare = (base: DocRedirectCycleRevision, head: DocRedirectCycleRevision) =>
  compareDocRedirectCycleImpact({ base, head });

describe('offline retained documentation redirect cycle impact', () => {
  it('finds a new self-loop and preserves the source location and entry chain', () => {
    const caller = link('guide/start.md', 8, '../old');
    const result = compare(
      revision({ links: [caller] }),
      revision({
        links: [caller],
        redirects: [{ from: 'old', to: 'old' }],
      }),
    );
    expect(result.cycles).toEqual([
      {
        status: 'new-cycle',
        cycle: ['old'],
        callers: [
          {
            sourcePath: 'guide/start.md',
            line: 8,
            sourceRoute: 'guide/start.md',
            destination: '../old',
            entryChain: ['old'],
          },
        ],
      },
    ]);
  });

  it('groups several shortest entry chains by the canonical loop and detects downstream changes', () => {
    const first = link('a.md', 2, 'entry-a');
    const second = link('b.md', 9, 'entry-b');
    const baseRedirects = [
      { from: 'entry-a', to: 'loop-z' },
      { from: 'entry-b', to: 'entry-b' },
      { from: 'loop-z', to: 'loop-a' },
      { from: 'loop-a', to: 'loop-z' },
    ];
    const headRedirects = [
      { from: 'entry-a', to: 'loop-z' },
      { from: 'entry-b', to: 'loop-a' },
      { from: 'loop-z', to: 'loop-a' },
      { from: 'loop-a', to: 'loop-z' },
    ];
    const result = compare(
      revision({ links: [first, second], redirects: baseRedirects }),
      revision({ links: [first, second], redirects: headRedirects }),
    );
    expect(result.cycles).toEqual([
      {
        status: 'new-callers',
        cycle: ['loop-a', 'loop-z'],
        callers: [
          {
            sourcePath: 'a.md',
            line: 2,
            sourceRoute: 'a.md',
            destination: 'entry-a',
            entryChain: ['entry-a', 'loop-z'],
          },
          {
            sourcePath: 'b.md',
            line: 9,
            sourceRoute: 'b.md',
            destination: 'entry-b',
            entryChain: ['entry-b', 'loop-a'],
          },
        ],
      },
    ]);
  });

  it('omits a retained link whose head redirect chain ends at a real page', () => {
    const caller = link('guide.md', 4, 'entry');
    const result = compare(
      revision({
        links: [caller],
        redirects: [
          { from: 'entry', to: 'old' },
          { from: 'old', to: 'entry' },
        ],
      }),
      revision({ links: [caller], redirects: [{ from: 'entry', to: 'page' }] }),
    );
    expect(result.cycles).toEqual([]);
  });

  it('returns no findings when either caller-normalized route map is incomplete', () => {
    const caller = link('guide.md', 4, 'loop');
    const result = compare(
      revision({ links: [caller] }),
      revision({ complete: false, links: [caller], redirects: [{ from: 'loop', to: 'loop' }] }),
    );
    expect(result).toMatchObject({ complete: false, evidenceCeiling: 'static_tool', cycles: [] });
  });

  it('honors the resolver hop boundary', () => {
    const caller = link('guide.md', 1, 'r0');
    const chain = (length: number) => [
      ...Array.from({ length }, (_, i) => ({ from: `r${i}`, to: `r${i + 1}` })),
      { from: `r${length}`, to: `r${length}` },
    ];
    expect(
      compare(revision({ links: [caller] }), revision({ links: [caller], redirects: chain(15) }))
        .cycles,
    ).toHaveLength(1);
    expect(
      compare(revision({ links: [caller] }), revision({ links: [caller], redirects: chain(16) }))
        .cycles,
    ).toEqual([]);
  });

  it('is stable under permutations and does not mutate revisions', () => {
    const callers = [link('z.md', 3, 'left'), link('a.md', 7, 'right')];
    const redirects = [
      { from: 'left', to: 'b' },
      { from: 'right', to: 'a' },
      { from: 'a', to: 'b' },
      { from: 'b', to: 'a' },
    ];
    const base = revision({ links: callers });
    const head = revision({ links: callers, redirects });
    const before = structuredClone({ base, head });
    const expected = compare(base, head);
    expect(
      compare(
        {
          ...base,
          files: [...base.files].reverse(),
          routes: [...base.routes].reverse(),
          links: [...base.links].reverse(),
        },
        {
          ...head,
          files: [...head.files].reverse(),
          routes: [...head.routes].reverse(),
          redirects: [...head.redirects].reverse(),
          links: [...head.links].reverse(),
        },
      ),
    ).toEqual(expected);
    expect({ base, head }).toEqual(before);
  });

  it('rejects malformed records, duplicate routes, sparse arrays, and exact limit overflows', () => {
    const good = revision();
    for (const bad of [
      { ...good, complete: 'yes' },
      { ...good, routes: [{ route: '../bad', filePath: 'x.md' }] },
      {
        ...good,
        files: [{ path: 'x.md' }],
        routes: [
          { route: 'x', filePath: 'x.md' },
          { route: 'x', filePath: 'x.md' },
        ],
      },
      { ...good, links: [link('missing.md', 0, 'x')] },
      { ...good, links: new Array(1) },
      { ...good, files: Array.from({ length: 1001 }, (_, i) => ({ path: `f${i}.md` })) },
      { ...good, redirects: Array.from({ length: 1001 }, (_, i) => ({ from: `r${i}`, to: 'x' })) },
    ]) {
      expect(() => compare(good, bad as DocRedirectCycleRevision)).toThrow(
        'invalid normalized input',
      );
    }
    expect(() =>
      compare(good, {
        ...good,
        links: [{ ...link('x.md', 1, 'x'), destination: 'x'.repeat(2049) }],
      }),
    ).toThrow('invalid normalized input');
    const conflict = revision({
      links: [link('source.md', 1, 'x')],
      redirects: [
        { from: 'x', to: 'x' },
        { from: 'x', to: 'target' },
      ],
    });
    expect(compare(revision({ links: conflict.links }), conflict).cycles).toEqual([]);
  });

  it('accepts collection limits exactly and ignores non-cycle diagnostics', () => {
    const files = Array.from({ length: 1000 }, (_, i) => ({ path: `f${i}.md`, anchors: [] }));
    const routes = files.map((file, i) => ({ route: `r${i}`, filePath: file.path }));
    const links = files.map((file, i) => link(file.path, 1, 'missing', `r${i}`));
    const atLimit = { complete: true, files, routes, redirects: [], links };
    expect(compare(atLimit, atLimit)).toMatchObject({ complete: true, cycles: [] });
    const redirectBoundary = revision({
      links: [link('r0.md', 1, 'x'.repeat(2048), 'r0')],
      redirects: Array.from({ length: 1000 }, (_, i) => ({ from: `r${i}`, to: 'terminal' })),
    });
    expect(compare(redirectBoundary, redirectBoundary)).toMatchObject({
      complete: true,
      cycles: [],
    });
  });
});
