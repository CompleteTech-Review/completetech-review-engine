import { describe, expect, it } from 'vitest';
import {
  compareHelmStatefulClaimRetention,
  type HelmStatefulSetDocument,
  type HelmStatefulSetRender,
} from '../src/helm-stateful-claim-retention.js';

const chart = (version = '1.0.0') => ({ name: 'ledger', version });

const statefulSet = (
  overrides: Partial<HelmStatefulSetDocument> & { readonly name?: string } = {},
): HelmStatefulSetDocument => ({
  documentIndex: 0,
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  name: 'db',
  namespace: 'prod',
  volumeClaimTemplates: [{ name: 'data' }],
  ...overrides,
});

const render = (
  revision: string,
  documents: readonly HelmStatefulSetDocument[],
  options: {
    readonly version?: string;
    readonly completeness?: HelmStatefulSetRender['completeness'];
    readonly path?: string;
  } = {},
): HelmStatefulSetRender => ({
  chart: chart(options.version ?? '1.0.0'),
  renderRevision: revision,
  completeness: options.completeness ?? 'complete',
  templates: [{ path: options.path ?? 'templates/statefulset.yaml', documents }],
});

const compare = (
  before: HelmStatefulSetRender,
  after: HelmStatefulSetRender,
  beforeContext = 'prod-values-v1',
  afterContext = beforeContext,
) =>
  compareHelmStatefulClaimRetention({
    before,
    after,
    renderContext: { before: beforeContext, after: afterContext },
  });

describe('Helm StatefulSet claim retention policy comparison', () => {
  it('treats omitted policy and omitted fields as equivalent to explicit Retain', () => {
    const omitted = render('rev-1', [statefulSet()]);
    const explicitRetain = render(
      'rev-2',
      [
        statefulSet({
          persistentVolumeClaimRetentionPolicy: {
            whenDeleted: 'Retain',
            whenScaled: 'Retain',
          },
        }),
      ],
      { version: '1.1.0' },
    );

    const forward = compare(omitted, explicitRetain);
    const backward = compare(explicitRetain, omitted);

    expect(forward).toEqual({
      transitions: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
    expect(backward).toEqual(forward);
  });

  it('reports whenDeleted and whenScaled transitions to Delete independently', () => {
    const before = render('rev-1', [statefulSet()]);
    const afterWhenDeleted = render(
      'rev-2',
      [
        statefulSet({
          persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Delete' },
        }),
      ],
      { version: '1.2.0' },
    );
    const afterWhenScaled = render(
      'rev-2',
      [
        statefulSet({
          persistentVolumeClaimRetentionPolicy: { whenScaled: 'Delete' },
        }),
      ],
      { version: '1.2.0' },
    );
    const afterBoth = render(
      'rev-2',
      [
        statefulSet({
          persistentVolumeClaimRetentionPolicy: {
            whenDeleted: 'Delete',
            whenScaled: 'Delete',
          },
        }),
      ],
      { version: '1.2.0' },
    );

    const deletedOnly = compare(before, afterWhenDeleted);
    expect(deletedOnly.transitions).toEqual([
      {
        code: 'retention-policy-changed-to-delete',
        chart: { name: 'ledger', beforeVersion: '1.0.0', afterVersion: '1.2.0' },
        renderRevision: { before: 'rev-1', after: 'rev-2' },
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'prod' },
        source: {
          before: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
          after: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
        },
        field: 'whenDeleted',
        from: 'Retain',
        to: 'Delete',
        defaulted: { before: true, after: false },
        claimTemplates: [{ name: 'data', state: 'retained' }],
        evidenceLevel: 'static_tool',
      },
    ]);

    const scaledOnly = compare(before, afterWhenScaled);
    expect(scaledOnly.transitions.map((t) => t.field)).toEqual(['whenScaled']);
    expect(scaledOnly.transitions[0]?.defaulted).toEqual({ before: true, after: false });

    const both = compare(before, afterBoth);
    expect(both.transitions).toHaveLength(2);
    expect(both.transitions.map((t) => t.field)).toEqual(['whenDeleted', 'whenScaled']);
    expect(both.diagnostics).toEqual([]);
    expect(both.evidenceCeiling).toBe('static_tool');
  });

  it('associates two templates in deterministic order and tracks a removed template', () => {
    const before = render('rev-1', [
      statefulSet({
        volumeClaimTemplates: [{ name: 'wal' }, { name: 'data' }],
      }),
    ]);
    const afterRetained = render(
      'rev-2',
      [
        statefulSet({
          persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Delete' },
          volumeClaimTemplates: [{ name: 'data' }, { name: 'wal' }],
        }),
      ],
      { path: 'templates/db-sts.yaml', version: '2.0.0' },
    );

    const retainedResult = compare(before, afterRetained);
    expect(retainedResult.transitions[0]?.claimTemplates).toEqual([
      { name: 'data', state: 'retained' },
      { name: 'wal', state: 'retained' },
    ]);
    expect(retainedResult.transitions[0]?.source).toEqual({
      before: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
      after: { templatePath: 'templates/db-sts.yaml', documentIndex: 0 },
    });

    const afterRemoved = render('rev-2', [
      statefulSet({
        persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Delete' },
        volumeClaimTemplates: [{ name: 'data' }],
      }),
    ]);

    const removedResult = compare(before, afterRemoved);
    expect(removedResult.transitions[0]?.claimTemplates).toEqual([
      { name: 'data', state: 'retained' },
      { name: 'wal', state: 'removed' },
    ]);
  });

  it('distinguishes the same workload name in another namespace', () => {
    const before = render('rev-1', [
      statefulSet({ documentIndex: 0, name: 'db', namespace: 'blue' }),
      statefulSet({ documentIndex: 1, name: 'db', namespace: 'green' }),
    ]);
    const after = render('rev-2', [
      statefulSet({
        documentIndex: 0,
        name: 'db',
        namespace: 'blue',
        persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Delete' },
      }),
      statefulSet({
        documentIndex: 1,
        name: 'db',
        namespace: 'green',
        persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Retain' },
      }),
    ]);

    const result = compare(before, after);
    expect(result.transitions).toHaveLength(1);
    expect(result.transitions[0]?.resource.namespace).toBe('blue');
  });

  it('emits a diagnostic for an unknown policy without asserting a Delete transition', () => {
    const before = render('rev-1', [
      statefulSet({
        persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Retain' },
      }),
    ]);
    const after = render('rev-2', [
      statefulSet({
        persistentVolumeClaimRetentionPolicy: {
          whenDeleted: 'Archive',
          whenScaled: 'Delete',
        },
      }),
    ]);

    const result = compare(before, after);
    expect(result.transitions.map((t) => t.field)).toEqual(['whenScaled']);
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-retention-policy',
        side: 'after',
        chart: chart('1.0.0'),
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'prod' },
        source: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
        field: 'whenDeleted',
        value: 'Archive',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns no transitions for failed, incomplete, incomparable, or ambiguous renders', () => {
    const before = render('rev-1', [statefulSet()]);
    const deleteAfter = render('rev-2', [
      statefulSet({
        persistentVolumeClaimRetentionPolicy: { whenDeleted: 'Delete' },
      }),
    ]);

    for (const completeness of ['failed', 'incomplete'] as const) {
      const result = compare(before, render('rev-2', [], { completeness }));
      expect(result).toEqual({
        transitions: [],
        diagnostics: [
          {
            code: 'render-unavailable',
            completeness: { before: 'complete', after: completeness },
            evidenceLevel: 'static_tool',
          },
        ],
        evidenceCeiling: 'static_tool',
      });
    }

    expect(compare(before, deleteAfter, 'ctx-a', 'ctx-b')).toEqual({
      transitions: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });

    const ambiguous = render('rev-2', [
      statefulSet({ documentIndex: 0 }),
      statefulSet({ documentIndex: 1 }),
    ]);
    expect(compare(before, ambiguous)).toEqual({
      transitions: [],
      diagnostics: [
        {
          code: 'ambiguous-render',
          side: 'after',
          resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'prod' },
          sources: [
            { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
            { templatePath: 'templates/statefulset.yaml', documentIndex: 1 },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
  });

  it('ignores non-StatefulSet documents and rejects invalid normalized input', () => {
    const before = render('rev-1', [
      {
        documentIndex: 0,
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        name: 'web',
        namespace: 'prod',
      },
      statefulSet({ documentIndex: 1 }),
    ]);
    const after = render('rev-2', [
      {
        documentIndex: 0,
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        name: 'web',
        namespace: 'prod',
      },
      statefulSet({ documentIndex: 1 }),
    ]);
    expect(compare(before, after).transitions).toEqual([]);

    expect(() =>
      compare(before, {
        ...after,
        chart: { name: 'other-chart', version: '1.0.0' },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare(
        before,
        render('rev-2', [
          statefulSet({
            volumeClaimTemplates: [{ name: 'data' }, { name: 'data' }],
          }),
        ]),
      ),
    ).toThrow('invalid normalized input');
  });
});
