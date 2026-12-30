import { describe, expect, it } from 'vitest';
import { findHelmDuplicateResources } from '../src/helm-duplicate-resources.js';
import type {
  HelmRenderCompleteness,
  HelmTemplateInventory,
} from '../src/helm-render-inventory.js';
import type { ManifestReportEntry, ManifestResource } from '../src/manifest-validation-evidence.js';

const chart = { name: 'shop', version: '2.1.0' };

const doc = (
  documentIndex: number,
  name: string,
  options: { apiVersion?: string; kind?: string; namespace?: string } = {},
): ManifestResource => ({
  documentIndex,
  apiVersion: options.apiVersion ?? 'v1',
  kind: options.kind ?? 'ConfigMap',
  name,
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
});

const renderInput = (
  templates: readonly HelmTemplateInventory[],
  options: {
    renderRevision?: string;
    completeness?: HelmRenderCompleteness;
    report?: readonly ManifestReportEntry[];
    validationRevision?: string;
    validationChart?: { name: string; version: string };
  } = {},
) => {
  const renderRevision = options.renderRevision ?? 'render-1';
  return {
    chart,
    renderRevision,
    completeness: options.completeness ?? 'complete',
    templates,
    validation: {
      chart: options.validationChart ?? chart,
      renderRevision: options.validationRevision ?? renderRevision,
      report: options.report ?? [],
    },
  };
};

describe('Helm duplicate resource detection', () => {
  it('groups duplicate declarations across separate template files', () => {
    const result = findHelmDuplicateResources(
      renderInput([
        {
          path: 'templates/b.yaml',
          documents: [doc(0, 'settings', { namespace: 'prod' })],
        },
        {
          path: 'templates/a.yaml',
          documents: [doc(2, 'settings', { namespace: 'prod' }), doc(0, 'unique')],
        },
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.validationDiagnostics).toEqual([]);
    expect(result.duplicates).toEqual([
      {
        code: 'duplicate-resource',
        apiVersion: 'v1',
        kind: 'ConfigMap',
        namespace: 'prod',
        name: 'settings',
        locations: [
          { templatePath: 'templates/a.yaml', documentIndex: 2 },
          { templatePath: 'templates/b.yaml', documentIndex: 0 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('groups duplicate declarations within a single multi-document template file', () => {
    const result = findHelmDuplicateResources(
      renderInput([
        {
          path: 'templates/all.yaml',
          documents: [
            doc(10, 'app-config', { namespace: 'default' }),
            doc(2, 'app-config', { namespace: 'default' }),
            doc(0, 'app-config', { namespace: 'default' }),
          ],
        },
      ]),
    );

    expect(result.duplicates).toEqual([
      {
        code: 'duplicate-resource',
        apiVersion: 'v1',
        kind: 'ConfigMap',
        namespace: 'default',
        name: 'app-config',
        locations: [
          { templatePath: 'templates/all.yaml', documentIndex: 0 },
          { templatePath: 'templates/all.yaml', documentIndex: 2 },
          { templatePath: 'templates/all.yaml', documentIndex: 10 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('separates resources by explicit namespace without inferring default', () => {
    const result = findHelmDuplicateResources(
      renderInput([
        {
          path: 'templates/a.yaml',
          documents: [
            doc(0, 'shared'),
            doc(1, 'shared', { namespace: 'default' }),
            doc(2, 'shared', { namespace: 'staging' }),
          ],
        },
        {
          path: 'templates/b.yaml',
          documents: [doc(0, 'shared'), doc(1, 'shared', { namespace: 'prod' })],
        },
      ]),
    );

    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0]).toEqual({
      code: 'duplicate-resource',
      apiVersion: 'v1',
      kind: 'ConfigMap',
      name: 'shared',
      locations: [
        { templatePath: 'templates/a.yaml', documentIndex: 0 },
        { templatePath: 'templates/b.yaml', documentIndex: 0 },
      ],
      evidenceLevel: 'static_tool',
    });
    expect('namespace' in result.duplicates[0]!).toBe(false);
  });

  it('separates resources by apiVersion and kind', () => {
    const result = findHelmDuplicateResources(
      renderInput([
        {
          path: 'templates/a.yaml',
          documents: [
            doc(0, 'app', { apiVersion: 'v1', kind: 'ConfigMap', namespace: 'prod' }),
            doc(1, 'app', { apiVersion: 'v1', kind: 'Secret', namespace: 'prod' }),
            doc(2, 'app', { apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'prod' }),
            doc(3, 'app', {
              apiVersion: 'extensions/v1beta1',
              kind: 'Deployment',
              namespace: 'prod',
            }),
          ],
        },
      ]),
    );

    expect(result.duplicates).toEqual([]);
  });

  it('deduplicates repeated report rows and preserves validation diagnostics', () => {
    const result = findHelmDuplicateResources(
      renderInput(
        [
          {
            path: 'templates/a.yaml',
            documents: [doc(0, 'cfg', { namespace: 'prod' })],
          },
          {
            path: 'templates/b.yaml',
            documents: [doc(0, 'cfg', { namespace: 'prod' })],
          },
        ],
        {
          report: [
            {
              path: 'templates/a.yaml',
              ...doc(0, 'cfg', { namespace: 'prod' }),
              status: 'valid',
            },
            {
              path: 'templates/a.yaml',
              ...doc(0, 'cfg', { namespace: 'prod' }),
              status: 'valid',
            },
            {
              path: 'templates/a.yaml',
              ...doc(0, 'cfg', { namespace: 'prod' }),
              status: 'invalid',
            },
            {
              path: 'templates/orphan.yaml',
              ...doc(0, 'ghost', { namespace: 'prod' }),
              status: 'valid',
            },
          ],
        },
      ),
    );

    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0]!.locations).toEqual([
      { templatePath: 'templates/a.yaml', documentIndex: 0 },
      { templatePath: 'templates/b.yaml', documentIndex: 0 },
    ]);
    expect(result.validationDiagnostics).toEqual([
      {
        code: 'conflicting-results',
        path: 'templates/a.yaml',
        resource: doc(0, 'cfg', { namespace: 'prod' }),
      },
      {
        code: 'unmatched-result',
        path: 'templates/orphan.yaml',
        resource: doc(0, 'ghost', { namespace: 'prod' }),
      },
    ]);
  });

  it('marks failed and incomplete renders inconclusive while preserving validation diagnostics', () => {
    for (const completeness of ['failed', 'incomplete'] as const) {
      const result = findHelmDuplicateResources(
        renderInput(
          [
            { path: 'templates/a.yaml', documents: [doc(0, 'cfg', { namespace: 'prod' })] },
            { path: 'templates/b.yaml', documents: [doc(0, 'cfg', { namespace: 'prod' })] },
          ],
          {
            completeness,
            report: [
              {
                path: 'templates/untracked.yaml',
                ...doc(0, 'extra', { namespace: 'prod' }),
                status: 'valid',
              },
            ],
          },
        ),
      );

      expect(result.status).toBe('inconclusive');
      expect(result.completeness).toBe(completeness);
      expect(result.duplicates).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
      expect(result.validationDiagnostics).toEqual([
        {
          code: 'unmatched-result',
          path: 'templates/untracked.yaml',
          resource: doc(0, 'extra', { namespace: 'prod' }),
        },
      ]);
      expect(result.evidenceCeiling).toBe('static_tool');
    }
  });

  it('rejects mismatched validation chart identity or render revision', () => {
    expect(() =>
      findHelmDuplicateResources(
        renderInput([{ path: 'templates/a.yaml', documents: [doc(0, 'cfg')] }], {
          validationRevision: 'render-other',
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      findHelmDuplicateResources(
        renderInput([{ path: 'templates/a.yaml', documents: [doc(0, 'cfg')] }], {
          validationChart: { name: 'other', version: '2.1.0' },
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('returns duplicates and locations in stable order independent of input order', () => {
    const first = findHelmDuplicateResources(
      renderInput([
        {
          path: 'templates/z.yaml',
          documents: [
            doc(5, 'beta', { apiVersion: 'v1', kind: 'Service', namespace: 'ns-b' }),
            doc(1, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'ns-a' }),
            doc(0, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment' }),
          ],
        },
        {
          path: 'templates/a.yaml',
          documents: [
            doc(3, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'ns-a' }),
            doc(0, 'beta', { apiVersion: 'v1', kind: 'Service', namespace: 'ns-b' }),
            doc(1, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment' }),
          ],
        },
      ]),
    );

    const second = findHelmDuplicateResources(
      renderInput([
        {
          path: 'templates/a.yaml',
          documents: [
            doc(1, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment' }),
            doc(0, 'beta', { apiVersion: 'v1', kind: 'Service', namespace: 'ns-b' }),
            doc(3, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'ns-a' }),
          ],
        },
        {
          path: 'templates/z.yaml',
          documents: [
            doc(0, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment' }),
            doc(1, 'alpha', { apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'ns-a' }),
            doc(5, 'beta', { apiVersion: 'v1', kind: 'Service', namespace: 'ns-b' }),
          ],
        },
      ]),
    );

    expect(first).toEqual(second);
    expect(
      first.duplicates.map((item) => [
        item.apiVersion,
        item.kind,
        item.namespace ?? null,
        item.name,
        item.locations,
      ]),
    ).toEqual([
      [
        'apps/v1',
        'Deployment',
        null,
        'alpha',
        [
          { templatePath: 'templates/a.yaml', documentIndex: 1 },
          { templatePath: 'templates/z.yaml', documentIndex: 0 },
        ],
      ],
      [
        'apps/v1',
        'Deployment',
        'ns-a',
        'alpha',
        [
          { templatePath: 'templates/a.yaml', documentIndex: 3 },
          { templatePath: 'templates/z.yaml', documentIndex: 1 },
        ],
      ],
      [
        'v1',
        'Service',
        'ns-b',
        'beta',
        [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/z.yaml', documentIndex: 5 },
        ],
      ],
    ]);
  });

  it('bounds grouped output to one entry per duplicate identity and distinct location', () => {
    const templateCount = 5;
    const docsPerTemplate = 20;
    const templates = Array.from({ length: templateCount }, (_, t) => ({
      path: `templates/shard-${t}.yaml`,
      documents: Array.from({ length: docsPerTemplate }, (_, i) =>
        doc(i, `res-${i}`, { namespace: 'prod' }),
      ),
    }));

    const result = findHelmDuplicateResources(renderInput(templates));

    expect(result.duplicates).toHaveLength(docsPerTemplate);
    for (const duplicate of result.duplicates) {
      expect(duplicate.locations).toHaveLength(templateCount);
    }
  });
});
