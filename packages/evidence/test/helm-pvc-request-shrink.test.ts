import { describe, expect, it } from 'vitest';
import { compareHelmPvcRequestShrink } from '../src/helm-pvc-request-shrink.js';

const chart = { name: 'shop', version: '2.1.0' };
const pvc = (documentIndex: number, name: string, quantity?: string, namespace = 'demo') => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'PersistentVolumeClaim',
  name,
  namespace,
  ...(quantity === undefined ? {} : { spec: { resources: { requests: { storage: quantity } } } }),
});
const render = (
  revision: string,
  documents: ReturnType<typeof pvc>[],
  completeness = 'complete',
) => ({
  chart,
  renderRevision: revision,
  completeness: completeness as 'complete' | 'failed' | 'incomplete',
  templates: [{ path: 'templates/claim.yaml', documents }],
  validation: { chart, renderRevision: revision, report: [] },
});
const compare = (
  before: ReturnType<typeof render>,
  after: ReturnType<typeof render>,
  beforeContext = 'values-v1',
  afterContext = beforeContext,
) =>
  compareHelmPvcRequestShrink({
    before,
    after,
    renderContext: { before: beforeContext, after: afterContext },
  });

describe('Helm PVC request shrink comparison', () => {
  it('ignores equivalent decimal spellings and preserves both template coordinates for reductions', () => {
    const before = render('old', [pvc(3, 'data', '1.5Gi')]);
    const after = render('new', [pvc(8, 'data', '1536Mi')]);
    expect(compare(before, after).reductions).toEqual([]);

    const reduced = compare(before, render('new', [pvc(8, 'data', '1500Mi')]));
    expect(reduced.reductions).toEqual([
      {
        code: 'storage-request-reduced',
        namespace: 'demo',
        claimName: 'data',
        beforeRequest: '1.5Gi',
        afterRequest: '1500Mi',
        beforeSource: { templatePath: 'templates/claim.yaml', documentIndex: 3 },
        afterSource: { templatePath: 'templates/claim.yaml', documentIndex: 8 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('compares binary and decimal quantities exactly, including large values, and ignores growth', () => {
    expect(
      compare(
        render('a', [pvc(0, 'large', '9007199254740993')]),
        render('b', [pvc(0, 'large', '9007199254740992')]),
      ).reductions,
    ).toHaveLength(1);
    expect(
      compare(render('a', [pvc(0, 'disk', '1Gi')]), render('b', [pvc(0, 'disk', '1000M')]))
        .reductions,
    ).toHaveLength(1);
    expect(
      compare(render('a', [pvc(0, 'disk', '1Gi')]), render('b', [pvc(0, 'disk', '2Gi')]))
        .reductions,
    ).toEqual([]);
  });

  it('aligns by namespace and claim name and does not treat renamed claims as reductions', () => {
    const before = render('a', [pvc(0, 'data', '2Gi', 'blue')]);
    expect(compare(before, render('b', [pvc(0, 'data', '1Gi', 'green')])).reductions).toEqual([]);
    expect(compare(before, render('b', [pvc(0, 'renamed', '1Gi', 'blue')])).reductions).toEqual([]);
  });

  it('rejects duplicate standalone PVC identities in either render', () => {
    expect(() =>
      compare(render('a', [pvc(0, 'data', '2Gi'), pvc(1, 'data', '2Gi')]), render('b', [])),
    ).toThrow();
  });

  it('marks omitted and unsupported quantities inconclusive', () => {
    const before = render('a', [pvc(0, 'omitted'), pvc(1, 'unsupported', '2e3')]);
    const after = render('b', [pvc(0, 'omitted', '1Gi'), pvc(1, 'unsupported', '1Gi')]);
    const result = compare(before, after);
    expect(result.reductions).toEqual([]);
    expect(result.inconclusive.map(({ claimName, reason }) => [claimName, reason])).toEqual([
      ['omitted', 'storage-request-omitted'],
      ['unsupported', 'storage-quantity-unsupported'],
    ]);
    expect(result.inconclusive.every(({ evidenceLevel }) => evidenceLevel === 'static_tool')).toBe(
      true,
    );
  });

  it('does not infer reductions from failed renders or mismatched contexts', () => {
    const before = render('a', [pvc(0, 'data', '2Gi')]);
    for (const completeness of ['failed', 'incomplete'] as const) {
      const result = compare(before, render('b', [pvc(0, 'data', '1Gi')], completeness));
      expect(result.reductions).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
    }
    expect(compare(before, render('b', [pvc(0, 'data', '1Gi')]), 'a', 'b').diagnostics).toEqual([
      { code: 'incomparable-render-context', evidenceLevel: 'static_tool' },
    ]);
  });
});
