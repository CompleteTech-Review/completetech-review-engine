import { describe, expect, it } from 'vitest';
import {
  compareHelmStatefulOrdinalClaimReuse,
  type HelmStatefulOrdinalDocument,
  type HelmStatefulOrdinalRender,
} from '../src/helm-stateful-ordinal-claim-reuse.js';

const chart = (version = '1.0.0') => ({ name: 'ledger', version });

const statefulSet = (
  overrides: Partial<HelmStatefulOrdinalDocument> = {},
): HelmStatefulOrdinalDocument => ({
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
  documents: readonly HelmStatefulOrdinalDocument[],
  options: {
    readonly version?: string;
    readonly completeness?: HelmStatefulOrdinalRender['completeness'];
    readonly path?: string;
  } = {},
): HelmStatefulOrdinalRender => ({
  chart: chart(options.version ?? '1.0.0'),
  renderRevision: revision,
  completeness: options.completeness ?? 'complete',
  templates: [{ path: options.path ?? 'templates/statefulset.yaml', documents }],
});

const compare = (
  before: HelmStatefulOrdinalRender,
  after: HelmStatefulOrdinalRender,
  beforeContext = 'prod-values-v1',
  afterContext = beforeContext,
) =>
  compareHelmStatefulOrdinalClaimReuse({
    before,
    after,
    renderContext: { before: beforeContext, after: afterContext },
  });

describe('Helm StatefulSet ordinal claim identity reuse', () => {
  it('handles offsetting scale and start changes with intersecting, retired, and introduced intervals', () => {
    const before = render('rev-1', [statefulSet({ replicas: 3, startOrdinal: 0 })]);
    const after = render('rev-2', [statefulSet({ replicas: 4, startOrdinal: 2 })], {
      path: 'templates/db-sts.yaml',
      version: '2.0.0',
    });

    const result = compare(before, after);
    expect(result.namingConvention).toBe('{template}-{workload}-{ordinal}');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);

    expect(result.reused).toEqual([
      {
        code: 'claim-interval-reused',
        chart: { name: 'ledger', beforeVersion: '1.0.0', afterVersion: '2.0.0' },
        renderRevision: { before: 'rev-1', after: 'rev-2' },
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'prod' },
        source: {
          before: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
          after: { templatePath: 'templates/db-sts.yaml', documentIndex: 0 },
        },
        templateName: 'data',
        templateState: 'retained',
        namingConvention: '{template}-{workload}-{ordinal}',
        claimNamePattern: 'data-db-<ordinal>',
        interval: { start: 2, endExclusive: 3, count: 1 },
        firstClaimName: 'data-db-2',
        lastClaimName: 'data-db-2',
        defaulted: {
          before: { start: false, replicas: false },
          after: { start: false, replicas: false },
        },
        evidenceLevel: 'static_tool',
      },
    ]);

    expect(result.retired).toEqual([
      {
        code: 'claim-interval-retired',
        chart: { name: 'ledger', beforeVersion: '1.0.0', afterVersion: '2.0.0' },
        renderRevision: { before: 'rev-1', after: 'rev-2' },
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'prod' },
        source: {
          before: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
          after: { templatePath: 'templates/db-sts.yaml', documentIndex: 0 },
        },
        templateName: 'data',
        templateState: 'retained',
        namingConvention: '{template}-{workload}-{ordinal}',
        claimNamePattern: 'data-db-<ordinal>',
        interval: { start: 0, endExclusive: 2, count: 2 },
        firstClaimName: 'data-db-0',
        lastClaimName: 'data-db-1',
        defaulted: {
          before: { start: false, replicas: false },
          after: { start: false, replicas: false },
        },
        evidenceLevel: 'static_tool',
      },
    ]);

    expect(result.introduced).toEqual([
      {
        code: 'claim-interval-introduced',
        chart: { name: 'ledger', beforeVersion: '1.0.0', afterVersion: '2.0.0' },
        renderRevision: { before: 'rev-1', after: 'rev-2' },
        resource: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'db', namespace: 'prod' },
        source: {
          before: { templatePath: 'templates/statefulset.yaml', documentIndex: 0 },
          after: { templatePath: 'templates/db-sts.yaml', documentIndex: 0 },
        },
        templateName: 'data',
        templateState: 'retained',
        namingConvention: '{template}-{workload}-{ordinal}',
        claimNamePattern: 'data-db-<ordinal>',
        interval: { start: 3, endExclusive: 6, count: 3 },
        firstClaimName: 'data-db-3',
        lastClaimName: 'data-db-5',
        defaulted: {
          before: { start: false, replicas: false },
          after: { start: false, replicas: false },
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats touching intervals as disjoint with no reuse', () => {
    const before = render('rev-1', [statefulSet({ replicas: 3, startOrdinal: 0 })]);
    const after = render('rev-2', [statefulSet({ replicas: 3, startOrdinal: 3 })]);

    const result = compare(before, after);
    expect(result.reused).toEqual([]);
    expect(result.retired.map((entry) => entry.interval)).toEqual([
      { start: 0, endExclusive: 3, count: 3 },
    ]);
    expect(result.introduced.map((entry) => entry.interval)).toEqual([
      { start: 3, endExclusive: 6, count: 3 },
    ]);
    expect(result.retired[0]?.firstClaimName).toBe('data-db-0');
    expect(result.retired[0]?.lastClaimName).toBe('data-db-2');
    expect(result.introduced[0]?.firstClaimName).toBe('data-db-3');
    expect(result.introduced[0]?.lastClaimName).toBe('data-db-5');
  });

  it('handles complete replacement with a gap and handles two-sided retired intervals on shrink inside range', () => {
    const gapBefore = render('rev-1', [statefulSet({ replicas: 2, startOrdinal: 0 })]);
    const gapAfter = render('rev-2', [statefulSet({ replicas: 2, startOrdinal: 10 })]);
    const gapResult = compare(gapBefore, gapAfter);
    expect(gapResult.reused).toEqual([]);
    expect(gapResult.retired.map((entry) => entry.interval)).toEqual([
      { start: 0, endExclusive: 2, count: 2 },
    ]);
    expect(gapResult.introduced.map((entry) => entry.interval)).toEqual([
      { start: 10, endExclusive: 12, count: 2 },
    ]);

    const shrinkBefore = render('rev-1', [statefulSet({ replicas: 6, startOrdinal: 0 })]);
    const shrinkAfter = render('rev-2', [statefulSet({ replicas: 2, startOrdinal: 2 })]);
    const shrinkResult = compare(shrinkBefore, shrinkAfter);
    expect(shrinkResult.reused.map((entry) => entry.interval)).toEqual([
      { start: 2, endExclusive: 4, count: 2 },
    ]);
    expect(shrinkResult.retired.map((entry) => entry.interval)).toEqual([
      { start: 0, endExclusive: 2, count: 2 },
      { start: 4, endExclusive: 6, count: 2 },
    ]);
    expect(shrinkResult.introduced).toEqual([]);
  });

  it('handles scale to zero and scale from zero without expanding replicas', () => {
    const toZero = compare(
      render('rev-1', [statefulSet({ replicas: 1_000_000, startOrdinal: 500 })]),
      render('rev-2', [statefulSet({ replicas: 0, startOrdinal: 500 })]),
    );
    expect(toZero.reused).toEqual([]);
    expect(toZero.introduced).toEqual([]);
    expect(toZero.retired).toHaveLength(1);
    expect(toZero.retired[0]?.interval).toEqual({
      start: 500,
      endExclusive: 1_000_500,
      count: 1_000_000,
    });
    expect(toZero.retired[0]?.firstClaimName).toBe('data-db-500');
    expect(toZero.retired[0]?.lastClaimName).toBe('data-db-1000499');

    const fromZero = compare(
      render('rev-1', [statefulSet({ replicas: 0, startOrdinal: 10 })]),
      render('rev-2', [statefulSet({ replicas: 1_000_000, startOrdinal: 10 })]),
    );
    expect(fromZero.reused).toEqual([]);
    expect(fromZero.retired).toEqual([]);
    expect(fromZero.introduced).toHaveLength(1);
    expect(fromZero.introduced[0]?.interval).toEqual({
      start: 10,
      endExclusive: 1_000_010,
      count: 1_000_000,
    });
  });

  it('defaults omitted startOrdinal to 0 and omitted replicas to 1', () => {
    const result = compare(
      render('rev-1', [statefulSet()]),
      render('rev-2', [statefulSet({ replicas: 1, startOrdinal: 0 })]),
    );
    expect(result.retired).toEqual([]);
    expect(result.introduced).toEqual([]);
    expect(result.reused).toHaveLength(1);
    expect(result.reused[0]?.interval).toEqual({ start: 0, endExclusive: 1, count: 1 });
    expect(result.reused[0]?.defaulted).toEqual({
      before: { start: true, replicas: true },
      after: { start: false, replicas: false },
    });
  });

  it('distinguishes equal workload names in distinct namespaces', () => {
    const before = render('rev-1', [
      statefulSet({
        documentIndex: 0,
        name: 'db',
        namespace: 'blue',
        replicas: 3,
        startOrdinal: 0,
      }),
      statefulSet({
        documentIndex: 1,
        name: 'db',
        namespace: 'green',
        replicas: 3,
        startOrdinal: 0,
      }),
    ]);
    const after = render('rev-2', [
      statefulSet({
        documentIndex: 0,
        name: 'db',
        namespace: 'blue',
        replicas: 3,
        startOrdinal: 3,
      }),
      statefulSet({
        documentIndex: 1,
        name: 'db',
        namespace: 'green',
        replicas: 3,
        startOrdinal: 0,
      }),
    ]);

    const result = compare(before, after);
    expect(result.retired).toHaveLength(1);
    expect(result.retired[0]?.resource.namespace).toBe('blue');
    expect(result.introduced).toHaveLength(1);
    expect(result.introduced[0]?.resource.namespace).toBe('blue');
    expect(result.reused).toHaveLength(1);
    expect(result.reused[0]?.resource.namespace).toBe('green');
  });

  it('separates removed and added templates deterministically', () => {
    const before = render('rev-1', [
      statefulSet({
        replicas: 2,
        startOrdinal: 1,
        volumeClaimTemplates: [{ name: 'wal' }, { name: 'data' }],
      }),
    ]);
    const after = render('rev-2', [
      statefulSet({
        replicas: 2,
        startOrdinal: 1,
        volumeClaimTemplates: [{ name: 'archive' }, { name: 'data' }],
      }),
    ]);

    const result = compare(before, after);
    expect(result.reused.map((entry) => [entry.templateName, entry.templateState])).toEqual([
      ['data', 'retained'],
    ]);
    expect(result.retired.map((entry) => [entry.templateName, entry.templateState])).toEqual([
      ['wal', 'removed'],
    ]);
    expect(result.introduced.map((entry) => [entry.templateName, entry.templateState])).toEqual([
      ['archive', 'added'],
    ]);
  });

  it('returns empty results with static_tool diagnostics for incomplete, failed, incomparable, or ambiguous renders', () => {
    const before = render('rev-1', [statefulSet({ replicas: 3, startOrdinal: 0 })]);
    const after = render('rev-2', [statefulSet({ replicas: 3, startOrdinal: 3 })]);

    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(compare(before, render('rev-2', [], { completeness }))).toEqual({
        namingConvention: '{template}-{workload}-{ordinal}',
        reused: [],
        retired: [],
        introduced: [],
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

    expect(compare(before, after, 'ctx-a', 'ctx-b')).toEqual({
      namingConvention: '{template}-{workload}-{ordinal}',
      reused: [],
      retired: [],
      introduced: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });

    const ambiguous = render('rev-2', [
      statefulSet({ documentIndex: 0 }),
      statefulSet({ documentIndex: 1 }),
    ]);
    expect(compare(before, ambiguous)).toEqual({
      namingConvention: '{template}-{workload}-{ordinal}',
      reused: [],
      retired: [],
      introduced: [],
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

  it('ignores non-StatefulSet documents and rejects invalid normalized inputs', () => {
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
    expect(compare(before, after).retired).toEqual([]);
    expect(compare(before, after).introduced).toEqual([]);

    expect(() =>
      compare(before, {
        ...after,
        chart: { name: 'other-chart', version: '1.0.0' },
      }),
    ).toThrow('invalid normalized input');

    expect(() => compare(before, render('rev-2', [statefulSet({ replicas: -1 })]))).toThrow(
      'invalid normalized input',
    );

    expect(() => compare(before, render('rev-2', [statefulSet({ startOrdinal: 1.5 })]))).toThrow(
      'invalid normalized input',
    );

    expect(() =>
      compare(
        before,
        render('rev-2', [
          statefulSet({
            startOrdinal: Number.MAX_SAFE_INTEGER,
            replicas: 2,
          }),
        ]),
      ),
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
