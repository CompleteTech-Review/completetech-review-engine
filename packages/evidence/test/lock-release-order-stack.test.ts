import { describe, expect, it } from 'vitest';
import { compareLockReleaseOrderStack } from '../src/lock-release-order-stack.js';

const site = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind,
  location: { path: 'src/worker.ts', line: id.charCodeAt(0) },
  ...extra,
});
const acquire = (id: string, lockId: string, reentrancy = 'non-reentrant') =>
  site(id, 'acquire', { lockId, reentrancy });
const release = (id: string, lockId: string, acquisitionSiteId: string) =>
  site(id, 'release', { lockId, acquisitionSiteId });
const graph = (
  nodes: ReturnType<typeof site>[],
  edges: [string, string][],
  extra: Record<string, unknown> = {},
) => ({
  complete: true,
  stackDiscipline: true,
  nodes,
  edges: edges.map(([from, to]) => ({ from, to })),
  entries: ['entry'],
  ...extra,
});
const compare = (before: unknown, after: unknown) =>
  compareLockReleaseOrderStack({ before: before as never, after: after as never });
const balanced = () =>
  graph(
    [
      site('entry', 'other'),
      acquire('outer', 'A'),
      acquire('inner', 'B'),
      release('release-inner', 'B', 'inner'),
      release('release-outer', 'A', 'outer'),
    ],
    [
      ['entry', 'outer'],
      ['outer', 'inner'],
      ['inner', 'release-inner'],
      ['release-inner', 'release-outer'],
    ],
  );
const outOfOrder = () =>
  graph(
    [
      site('entry', 'other'),
      acquire('outer', 'A'),
      acquire('inner', 'B'),
      release('release-outer', 'A', 'outer'),
      release('release-inner', 'B', 'inner'),
    ],
    [
      ['entry', 'outer'],
      ['outer', 'inner'],
      ['inner', 'release-outer'],
      ['release-outer', 'release-inner'],
    ],
  );

describe('lock release order stack', () => {
  it('detects a newly reachable balanced but out-of-order release with source locations', () => {
    const result = compare(balanced(), outOfOrder());
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'outer-lock-released-before-inner',
        lockId: 'A',
        outerAcquisitionSiteId: 'outer',
        innerAcquisitionSiteId: 'inner',
        evidenceLevel: 'model_inferred',
        witness: [
          { siteId: 'entry', location: { path: 'src/worker.ts', line: 101 } },
          { siteId: 'outer', location: { path: 'src/worker.ts', line: 111 } },
          { siteId: 'inner', location: { path: 'src/worker.ts', line: 105 } },
          { siteId: 'release-outer', location: { path: 'src/worker.ts', line: 114 } },
        ],
      },
    ]);
  });

  it('accepts valid alternative release orders and keeps mutually exclusive branches separate', () => {
    const branches = graph(
      [
        site('entry', 'other'),
        acquire('outer', 'A'),
        acquire('inner', 'B'),
        site('branch', 'other'),
        release('release-inner', 'B', 'inner'),
        release('release-outer', 'A', 'outer'),
        site('other-entry', 'other'),
        acquire('other-lock', 'C'),
        release('release-other', 'C', 'other-lock'),
      ],
      [
        ['entry', 'outer'],
        ['outer', 'inner'],
        ['inner', 'branch'],
        ['branch', 'release-inner'],
        ['release-inner', 'release-outer'],
        ['other-entry', 'other-lock'],
        ['other-lock', 'release-other'],
      ],
      { entries: ['entry', 'other-entry'] },
    );
    expect(compare(balanced(), branches).diagnostics).toEqual([]);
  });

  it('follows cleanup edges and reports the shortest reachable violating path', () => {
    const cleanup = graph(
      [
        site('entry', 'other'),
        acquire('outer', 'A'),
        acquire('inner', 'B'),
        site('try', 'other'),
        release('cleanup-outer', 'A', 'outer'),
        release('cleanup-inner', 'B', 'inner'),
      ],
      [
        ['entry', 'outer'],
        ['outer', 'inner'],
        ['inner', 'try'],
        ['try', 'cleanup-outer'],
        ['cleanup-outer', 'cleanup-inner'],
      ],
    );
    const witness = compare(balanced(), cleanup).diagnostics[0];
    expect(witness?.code).toBe('outer-lock-released-before-inner');
    if (witness?.code === 'outer-lock-released-before-inner')
      expect(witness.witness.map((step) => step.siteId)).toEqual([
        'entry',
        'outer',
        'inner',
        'try',
        'cleanup-outer',
      ]);
  });

  it('handles a safe loop without unbounded exploration', () => {
    const loop = graph(
      [
        site('entry', 'other'),
        acquire('outer', 'A'),
        acquire('inner', 'B'),
        release('release-inner', 'B', 'inner'),
        release('release-outer', 'A', 'outer'),
        site('again', 'other'),
      ],
      [
        ['entry', 'outer'],
        ['outer', 'inner'],
        ['inner', 'release-inner'],
        ['release-inner', 'release-outer'],
        ['release-outer', 'again'],
        ['again', 'outer'],
      ],
    );
    expect(compare(balanced(), loop).diagnostics).toEqual([]);
  });

  it('returns inconclusive for missing semantics, ambiguous reentrancy, or exhausted bounds', () => {
    const missing = graph([site('entry', 'other')], [], { stackDiscipline: false });
    const ambiguous = graph(
      [site('entry', 'other'), acquire('lock', 'A', 'unknown')],
      [['entry', 'lock']],
    );
    const repeated = graph(
      [site('entry', 'other'), acquire('lock', 'A', 'non-reentrant')],
      [
        ['entry', 'lock'],
        ['lock', 'lock'],
      ],
    );
    for (const candidate of [missing, ambiguous, repeated]) {
      expect(compare(balanced(), candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });

  it('does not report an out-of-order path already present before', () => {
    expect(compare(outOfOrder(), outOfOrder()).diagnostics).toEqual([]);
  });

  it('returns inconclusive for incomplete control flow', () => {
    expect(
      compare(
        balanced(),
        graph(
          outOfOrder().nodes,
          outOfOrder().edges.map(({ from, to }) => [from, to] as [string, string]),
          { complete: false },
        ),
      ),
    ).toMatchObject({ status: 'inconclusive' });
  });
});
