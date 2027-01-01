import { describe, expect, it } from 'vitest';
import { compareHelmServiceAddressFamily } from '../src/helm-service-address-family.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '1.0.0' };

const serviceDoc = (
  documentIndex: number,
  name: string,
  namespace?: string,
  apiVersion = 'v1',
  kind = 'Service',
) => ({
  documentIndex,
  apiVersion,
  kind,
  name,
  ...(namespace !== undefined ? { namespace } : {}),
});

const inventory = (
  documents: ReturnType<typeof serviceDoc>[],
  options: {
    renderRevision?: string;
    completeness?: 'complete' | 'incomplete' | 'failed';
    path?: string;
  } = {},
) => {
  const renderRevision = options.renderRevision ?? 'rev-1';
  const path = options.path ?? 'templates/service.yaml';
  return projectHelmRenderInventory({
    chart,
    renderRevision,
    completeness: options.completeness ?? 'complete',
    templates: [{ path, documents }],
    validation: { chart, renderRevision, report: [] },
  });
};

const obs = (
  documentIndex: number,
  name: string,
  fields: {
    namespace?: string;
    serviceType?: 'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName';
    ipFamilies?: readonly string[];
    ipFamilyPolicy?: 'SingleStack' | 'PreferDualStack' | 'RequireDualStack';
    templatePath?: string;
  } = {},
) => ({
  apiVersion: 'v1' as const,
  kind: 'Service' as const,
  name,
  ...(fields.namespace !== undefined ? { namespace: fields.namespace } : {}),
  source: {
    templatePath: fields.templatePath ?? 'templates/service.yaml',
    documentIndex,
  },
  ...(fields.serviceType !== undefined ? { serviceType: fields.serviceType } : {}),
  ...(fields.ipFamilies !== undefined ? { ipFamilies: fields.ipFamilies } : {}),
  ...(fields.ipFamilyPolicy !== undefined ? { ipFamilyPolicy: fields.ipFamilyPolicy } : {}),
});

describe('Helm Service primary IP family drift', () => {
  it('detects a dual-stack reorder as a primary IP family change with template references', () => {
    const before = inventory([serviceDoc(0, 'api', 'prod')], {
      renderRevision: 'rev-before',
      path: 'templates/before-svc.yaml',
    });
    const after = inventory([serviceDoc(2, 'api', 'prod')], {
      renderRevision: 'rev-after',
      path: 'templates/after-svc.yaml',
    });

    const result = compareHelmServiceAddressFamily({
      before,
      after,
      beforeObservations: [
        obs(0, 'api', {
          namespace: 'prod',
          serviceType: 'ClusterIP',
          ipFamilies: ['IPv4', 'IPv6'],
          ipFamilyPolicy: 'RequireDualStack',
          templatePath: 'templates/before-svc.yaml',
        }),
      ],
      afterObservations: [
        obs(2, 'api', {
          namespace: 'prod',
          serviceType: 'ClusterIP',
          ipFamilies: ['IPv6', 'IPv4'],
          ipFamilyPolicy: 'RequireDualStack',
          templatePath: 'templates/after-svc.yaml',
        }),
      ],
    });

    expect(result).toEqual({
      schemaVersion: 'helm-service-address-family/v1',
      status: 'complete',
      primaryFamilyChanges: [
        {
          code: 'service-primary-ip-family-changed',
          apiVersion: 'v1',
          kind: 'Service',
          name: 'api',
          namespace: 'prod',
          beforePrimaryFamily: 'IPv4',
          afterPrimaryFamily: 'IPv6',
          beforeIpFamilies: ['IPv4', 'IPv6'],
          afterIpFamilies: ['IPv6', 'IPv4'],
          beforeSource: { templatePath: 'templates/before-svc.yaml', documentIndex: 0 },
          afterSource: { templatePath: 'templates/after-svc.yaml', documentIndex: 2 },
          evidenceLevel: 'static_tool',
        },
      ],
      secondaryFamilyChanges: [],
      unassessed: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('distinguishes secondary family addition and removal from a primary change', () => {
    const before = inventory([serviceDoc(0, 'add-sec', 'demo'), serviceDoc(1, 'rem-sec', 'demo')]);
    const after = inventory([serviceDoc(0, 'add-sec', 'demo'), serviceDoc(1, 'rem-sec', 'demo')]);

    const result = compareHelmServiceAddressFamily({
      before,
      after,
      beforeObservations: [
        obs(0, 'add-sec', { namespace: 'demo', ipFamilies: ['IPv4'] }),
        obs(1, 'rem-sec', { namespace: 'demo', ipFamilies: ['IPv4', 'IPv6'] }),
      ],
      afterObservations: [
        obs(0, 'add-sec', { namespace: 'demo', ipFamilies: ['IPv4', 'IPv6'] }),
        obs(1, 'rem-sec', { namespace: 'demo', ipFamilies: ['IPv4'] }),
      ],
    });

    expect(result.primaryFamilyChanges).toEqual([]);
    expect(result.secondaryFamilyChanges).toEqual([
      {
        code: 'service-secondary-ip-family-added',
        apiVersion: 'v1',
        kind: 'Service',
        name: 'add-sec',
        namespace: 'demo',
        primaryFamily: 'IPv4',
        beforeIpFamilies: ['IPv4'],
        afterIpFamilies: ['IPv4', 'IPv6'],
        beforeSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'service-secondary-ip-family-removed',
        apiVersion: 'v1',
        kind: 'Service',
        name: 'rem-sec',
        namespace: 'demo',
        primaryFamily: 'IPv4',
        beforeIpFamilies: ['IPv4', 'IPv6'],
        afterIpFamilies: ['IPv4'],
        beforeSource: { templatePath: 'templates/service.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/service.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unassessed).toEqual([]);
  });

  it('does not report a primary change when ipFamilyPolicy changes but primary stays the same', () => {
    const inv = inventory([serviceDoc(0, 'api', 'demo')]);

    const result = compareHelmServiceAddressFamily({
      before: inv,
      after: inv,
      beforeObservations: [
        obs(0, 'api', {
          namespace: 'demo',
          ipFamilies: ['IPv4'],
          ipFamilyPolicy: 'SingleStack',
        }),
      ],
      afterObservations: [
        obs(0, 'api', {
          namespace: 'demo',
          ipFamilies: ['IPv4'],
          ipFamilyPolicy: 'PreferDualStack',
        }),
      ],
    });

    expect(result.primaryFamilyChanges).toEqual([]);
    expect(result.secondaryFamilyChanges).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('keeps Services with the same name in distinct namespaces separate', () => {
    const inv = inventory([serviceDoc(0, 'api', 'blue'), serviceDoc(1, 'api', 'green')]);

    const result = compareHelmServiceAddressFamily({
      before: inv,
      after: inv,
      beforeObservations: [
        obs(1, 'api', { namespace: 'green', ipFamilies: ['IPv4'] }),
        obs(0, 'api', { namespace: 'blue', ipFamilies: ['IPv4'] }),
      ],
      afterObservations: [
        obs(1, 'api', { namespace: 'green', ipFamilies: ['IPv4'] }),
        obs(0, 'api', { namespace: 'blue', ipFamilies: ['IPv6'] }),
      ],
    });

    expect(result.primaryFamilyChanges).toHaveLength(1);
    expect(result.primaryFamilyChanges[0]).toMatchObject({
      name: 'api',
      namespace: 'blue',
      beforePrimaryFamily: 'IPv4',
      afterPrimaryFamily: 'IPv6',
    });
  });

  it('treats unsupported IP families as explicit uncertainty rather than guessing', () => {
    const inv = inventory([serviceDoc(0, 'api', 'demo')]);

    const result = compareHelmServiceAddressFamily({
      before: inv,
      after: inv,
      beforeObservations: [obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv4'] })],
      afterObservations: [obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv5'] })],
    });

    expect(result.primaryFamilyChanges).toEqual([]);
    expect(result.secondaryFamilyChanges).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'unsupported-ip-family',
        side: 'after',
        apiVersion: 'v1',
        kind: 'Service',
        name: 'api',
        namespace: 'demo',
        beforeSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats duplicate ipFamilies entries as explicit uncertainty', () => {
    const inv = inventory([serviceDoc(0, 'api', 'demo')]);

    const result = compareHelmServiceAddressFamily({
      before: inv,
      after: inv,
      beforeObservations: [obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv4', 'IPv4'] })],
      afterObservations: [obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv6', 'IPv4'] })],
    });

    expect(result.primaryFamilyChanges).toEqual([]);
    expect(result.secondaryFamilyChanges).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'duplicate-ip-family',
        side: 'before',
        apiVersion: 'v1',
        kind: 'Service',
        name: 'api',
        namespace: 'demo',
        beforeSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('treats omitted or empty ipFamilies and missing observations as unknown', () => {
    const inv = inventory([
      serviceDoc(0, 'omitted', 'demo'),
      serviceDoc(1, 'empty', 'demo'),
      serviceDoc(2, 'missing-obs', 'demo'),
    ]);

    const result = compareHelmServiceAddressFamily({
      before: inv,
      after: inv,
      beforeObservations: [
        obs(0, 'omitted', { namespace: 'demo' }),
        obs(1, 'empty', { namespace: 'demo', ipFamilies: [] }),
        obs(2, 'missing-obs', { namespace: 'demo', ipFamilies: ['IPv4'] }),
      ],
      afterObservations: [
        obs(0, 'omitted', { namespace: 'demo', ipFamilies: ['IPv6'] }),
        obs(1, 'empty', { namespace: 'demo', ipFamilies: ['IPv6'] }),
      ],
    });

    expect(result.primaryFamilyChanges).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'unknown-ip-family',
        side: 'before',
        apiVersion: 'v1',
        kind: 'Service',
        name: 'empty',
        namespace: 'demo',
        beforeSource: { templatePath: 'templates/service.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/service.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'render-data-unavailable',
        side: 'after',
        apiVersion: 'v1',
        kind: 'Service',
        name: 'missing-obs',
        namespace: 'demo',
        beforeSource: { templatePath: 'templates/service.yaml', documentIndex: 2 },
        afterSource: { templatePath: 'templates/service.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unknown-ip-family',
        side: 'before',
        apiVersion: 'v1',
        kind: 'Service',
        name: 'omitted',
        namespace: 'demo',
        beforeSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/service.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('excludes ExternalName services without emitting findings or uncertainty', () => {
    const inv = inventory([serviceDoc(0, 'ext', 'demo'), serviceDoc(1, 'to-ext', 'demo')]);

    const result = compareHelmServiceAddressFamily({
      before: inv,
      after: inv,
      beforeObservations: [
        obs(0, 'ext', { namespace: 'demo', serviceType: 'ExternalName' }),
        obs(1, 'to-ext', { namespace: 'demo', serviceType: 'ClusterIP', ipFamilies: ['IPv4'] }),
      ],
      afterObservations: [
        obs(0, 'ext', { namespace: 'demo', serviceType: 'ExternalName' }),
        obs(1, 'to-ext', { namespace: 'demo', serviceType: 'ExternalName' }),
      ],
    });

    expect(result.primaryFamilyChanges).toEqual([]);
    expect(result.secondaryFamilyChanges).toEqual([]);
    expect(result.unassessed).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive diagnostics for incomplete or failed renders', () => {
    const complete = inventory([serviceDoc(0, 'api', 'demo')]);
    const incomplete = inventory([serviceDoc(0, 'api', 'demo')], { completeness: 'incomplete' });

    const result = compareHelmServiceAddressFamily({
      before: complete,
      after: incomplete,
      beforeObservations: [obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv4'] })],
      afterObservations: [obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv6'] })],
    });

    expect(result).toEqual({
      schemaVersion: 'helm-service-address-family/v1',
      status: 'inconclusive',
      primaryFamilyChanges: [],
      secondaryFamilyChanges: [],
      unassessed: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: 'complete',
          afterCompleteness: 'incomplete',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
  });

  it('ignores non-Service resources and non-retained Services', () => {
    const before = inventory([
      serviceDoc(0, 'api', 'demo', 'apps/v1', 'Deployment'),
      serviceDoc(1, 'removed', 'demo'),
    ]);
    const after = inventory([
      serviceDoc(0, 'api', 'demo', 'apps/v1', 'Deployment'),
      serviceDoc(1, 'added', 'demo'),
    ]);

    const result = compareHelmServiceAddressFamily({
      before,
      after,
      beforeObservations: [obs(1, 'removed', { namespace: 'demo', ipFamilies: ['IPv4'] })],
      afterObservations: [obs(1, 'added', { namespace: 'demo', ipFamilies: ['IPv6'] })],
    });

    expect(result.primaryFamilyChanges).toEqual([]);
    expect(result.secondaryFamilyChanges).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('rejects observations with mismatched source location, duplicate observations, or invalid bounds', () => {
    const inv = inventory([serviceDoc(0, 'api', 'demo')]);

    expect(() =>
      compareHelmServiceAddressFamily({
        before: inv,
        after: inv,
        beforeObservations: [obs(99, 'api', { namespace: 'demo', ipFamilies: ['IPv4'] })],
        afterObservations: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmServiceAddressFamily({
        before: inv,
        after: inv,
        beforeObservations: [
          obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv4'] }),
          obs(0, 'api', { namespace: 'demo', ipFamilies: ['IPv6'] }),
        ],
        afterObservations: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmServiceAddressFamily({
        before: inv,
        after: inv,
        beforeObservations: [obs(0, 'api', { namespace: 'other', ipFamilies: ['IPv4'] })],
        afterObservations: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
