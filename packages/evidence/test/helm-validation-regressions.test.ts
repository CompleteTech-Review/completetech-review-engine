import { describe, expect, it } from 'vitest';
import { compareHelmValidationRegressions } from '../src/helm-validation-regressions.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (documentIndex: number, name: string) => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Pod',
  name,
  namespace: 'demo',
});
const project = (
  revision: string,
  path: string,
  document: ReturnType<typeof resource>,
  status?: 'valid' | 'invalid' | 'skipped' | 'unsupported-schema',
  schemaVersion?: string,
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart: { ...chart, version: revision === 'before' ? chart.version : '3.0.0' },
    renderRevision: revision,
    completeness,
    templates: [{ path, documents: [document] }],
    validation: {
      chart: { ...chart, version: revision === 'before' ? chart.version : '3.0.0' },
      renderRevision: revision,
      report:
        status === undefined
          ? []
          : [
              {
                path,
                ...document,
                status,
                ...(schemaVersion === undefined ? {} : { schemaVersion }),
              },
            ],
    },
  });
const compare = (before: ReturnType<typeof project>, after: ReturnType<typeof project>) =>
  compareHelmValidationRegressions({
    before,
    after,
    renderContext: { before: 'prod-values-v1', after: 'prod-values-v1' },
  });

describe('Helm validation regression comparison', () => {
  it('matches moved resources by identity and preserves both sources and schema versions', () => {
    const result = compare(
      project('before', 'templates/old.yaml', resource(0, 'api'), 'valid', '1.29.0'),
      project('after', 'templates/new.yaml', resource(4, 'api'), 'invalid', '1.30.0'),
    );
    expect(result.invalidations).toEqual([
      {
        code: 'valid-resource-became-invalid',
        apiVersion: 'v1',
        kind: 'Pod',
        name: 'api',
        namespace: 'demo',
        beforeSource: { templatePath: 'templates/old.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/new.yaml', documentIndex: 4 },
        beforeSchemaVersion: '1.29.0',
        afterSchemaVersion: '1.30.0',
        beforeStatus: 'valid',
        afterStatus: 'invalid',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.coverageLosses).toEqual([]);
  });

  it('reports skipped, unsupported and missing reports as coverage losses', () => {
    const before = project('before', 'templates/old.yaml', resource(0, 'api'), 'valid', '1.29.0');
    for (const [status, expected] of [
      ['skipped', 'skipped'],
      ['unsupported-schema', 'unsupported-schema'],
      [undefined, 'unknown'],
    ] as const) {
      const after = project('after', 'templates/new.yaml', resource(1, 'api'), status);
      const result = compare(before, after);
      expect(result.invalidations).toEqual([]);
      expect(result.coverageLosses[0]).toMatchObject({
        code: 'valid-resource-lost-validation-coverage',
        beforeSource: { templatePath: 'templates/old.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/new.yaml', documentIndex: 1 },
        beforeSchemaVersion: '1.29.0',
        afterStatus: expected,
      });
    }
  });

  it('does not report unchanged failures or transitions that are not regressions from valid', () => {
    const invalid = project('before', 'templates/a.yaml', resource(0, 'api'), 'invalid');
    const sameInvalid = project('after', 'templates/b.yaml', resource(8, 'api'), 'invalid');
    expect(compare(invalid, sameInvalid)).toMatchObject({ invalidations: [], coverageLosses: [] });
    expect(
      compare(
        project('before', 'templates/a.yaml', resource(0, 'api'), 'skipped'),
        project('after', 'templates/b.yaml', resource(8, 'api'), 'invalid'),
      ),
    ).toMatchObject({ invalidations: [], coverageLosses: [] });
  });

  it('treats incomplete renders, incomparable contexts and duplicate identities as inconclusive', () => {
    const before = project('before', 'templates/a.yaml', resource(0, 'api'), 'valid');
    const incomplete = project(
      'after',
      'templates/b.yaml',
      resource(0, 'api'),
      'invalid',
      undefined,
      'incomplete',
    );
    expect(compare(before, incomplete).diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);
    expect(
      compareHelmValidationRegressions({
        before,
        after: project('after', 'templates/b.yaml', resource(0, 'api'), 'invalid'),
        renderContext: { before: 'one', after: 'two' },
      }).diagnostics,
    ).toEqual([{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }]);
    const duplicate = projectHelmRenderInventory({
      chart,
      renderRevision: 'after',
      completeness: 'complete',
      templates: [
        { path: 'templates/all.yaml', documents: [resource(0, 'api'), resource(1, 'api')] },
      ],
      validation: { chart, renderRevision: 'after', report: [] },
    });
    expect(compare(before, duplicate).diagnostics[0]).toMatchObject({
      code: 'ambiguous-resource-identity',
      name: 'api',
    });
  });
});
