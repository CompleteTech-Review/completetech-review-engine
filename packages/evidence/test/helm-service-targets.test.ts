import { describe, expect, it } from 'vitest';
import { compareHelmServiceTargets } from '../src/helm-service-targets.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const inventory = (
  revision: string,
  documents: Array<{ documentIndex: number; kind: string; name: string; namespace?: string }>,
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness: 'complete',
    templates: [
      {
        path: 'templates/app.yaml',
        documents: documents.map((d) => ({
          ...d,
          apiVersion: 'apps/v1',
          namespace: d.namespace ?? 'demo',
        })),
      },
    ],
    validation: { chart, renderRevision: revision, report: [] },
  });
const service = (
  revision: string,
  documentIndex: number,
  selector: Record<string, string> | undefined,
) => ({
  chart,
  renderRevision: revision,
  namespace: 'demo',
  templatePath: 'templates/app.yaml',
  documentIndex,
  name: 'web',
  ...(selector === undefined ? {} : { selector }),
});
const template = (
  revision: string,
  documentIndex: number,
  labels: Record<string, string>,
  namespace = 'demo',
) => ({
  chart,
  renderRevision: revision,
  namespace,
  templatePath: 'templates/app.yaml',
  documentIndex,
  name: 'web',
  workloadKind: 'Deployment',
  labels,
});
const compare = (
  beforeServices: ReturnType<typeof service>[],
  beforeTemplates: ReturnType<typeof template>[],
  afterServices: ReturnType<typeof service>[],
  afterTemplates: ReturnType<typeof template>[],
) =>
  compareHelmServiceTargets({
    before: {
      inventory: inventory('old', [
        { documentIndex: 0, kind: 'Service', name: 'web' },
        ...beforeTemplates.map((t) => ({
          documentIndex: t.documentIndex,
          kind: t.workloadKind,
          name: t.name,
          namespace: t.namespace,
        })),
      ]),
      completeness: 'complete',
      services: beforeServices,
      templates: beforeTemplates,
    },
    after: {
      inventory: inventory('new', [
        { documentIndex: 0, kind: 'Service', name: 'web' },
        ...afterTemplates.map((t) => ({
          documentIndex: t.documentIndex,
          kind: t.workloadKind,
          name: t.name,
          namespace: t.namespace,
        })),
      ]),
      completeness: 'complete',
      services: afterServices,
      templates: afterTemplates,
    },
  });

describe('Helm Service target comparison', () => {
  it('reports a selector label rename when the formerly matching pod template disappears', () => {
    const result = compare(
      [service('old', 0, { app: 'web' })],
      [template('old', 1, { app: 'web' })],
      [service('new', 0, { app: 'web' })],
      [template('new', 1, { app: 'frontend' })],
    );
    expect(result.losses).toHaveLength(1);
    expect(result.losses[0]).toMatchObject({
      code: 'service-targets-disappeared',
      service: { name: 'web' },
      evidenceLevel: 'static_tool',
    });
  });

  it('keeps a Service when any of multiple prior matching templates still matches', () => {
    const result = compare(
      [service('old', 0, { app: 'web' })],
      [template('old', 1, { app: 'web' }), template('old', 2, { app: 'web', tier: 'api' })],
      [service('new', 0, { app: 'web' })],
      [template('new', 1, { app: 'web', tier: 'api' })],
    );
    expect(result.losses).toEqual([]);
  });

  it('does not match labels in another namespace', () => {
    const result = compare(
      [service('old', 0, { app: 'web' })],
      [template('old', 1, { app: 'web' })],
      [service('new', 0, { app: 'web' })],
      [template('new', 1, { app: 'web' }, 'other')],
    );
    expect(result.losses).toHaveLength(1);
  });

  it('does not conclude an outage for selectorless Services, unsupported kinds or unresolved templates', () => {
    const selectorless = compare(
      [service('old', 0, undefined)],
      [],
      [service('new', 0, undefined)],
      [],
    );
    expect(selectorless.losses).toEqual([]);
    const unsupported = compare(
      [service('old', 0, { app: 'web' })],
      [{ ...template('old', 1, { app: 'web' }), workloadKind: 'CustomWorkload' }],
      [service('new', 0, { app: 'web' })],
      [],
    );
    expect(unsupported.losses).toEqual([]);
    expect(unsupported.diagnostics).toEqual([
      { code: 'unresolved-or-unsupported-template', evidenceLevel: 'static_tool' },
    ]);
    const unresolved = compare(
      [service('old', 0, { app: 'web' })],
      [template('old', 1, { app: 'web' })],
      [service('new', 0, { app: 'web' })],
      [{ ...template('new', 9, { app: 'web' }), templatePath: 'templates/missing.yaml' }],
    );
    expect(unresolved.losses).toEqual([]);
    expect(unresolved.diagnostics).toEqual([
      { code: 'unresolved-or-unsupported-template', evidenceLevel: 'static_tool' },
    ]);
  });

  it('rejects metadata that is not bound to its render inventory', () => {
    expect(() =>
      compareHelmServiceTargets({
        before: {
          inventory: inventory('old', [{ documentIndex: 0, kind: 'Service', name: 'web' }]),
          completeness: 'complete',
          services: [service('wrong', 0, { app: 'web' })],
          templates: [],
        },
        after: {
          inventory: inventory('new', []),
          completeness: 'complete',
          services: [],
          templates: [],
        },
      }),
    ).toThrow();
  });

  it('does not conclude an outage when either render is incomplete', () => {
    const result = compare(
      [service('old', 0, { app: 'web' })],
      [template('old', 1, { app: 'web' })],
      [service('new', 0, { app: 'web' })],
      [],
    );
    expect(result.losses).toHaveLength(1);
    const incomplete = compareHelmServiceTargets({
      before: {
        inventory: projectHelmRenderInventory({
          chart,
          renderRevision: 'old',
          completeness: 'incomplete',
          templates: [
            {
              path: 'templates/app.yaml',
              documents: [
                {
                  documentIndex: 0,
                  apiVersion: 'v1',
                  kind: 'Service',
                  name: 'web',
                  namespace: 'demo',
                },
                {
                  documentIndex: 1,
                  apiVersion: 'apps/v1',
                  kind: 'Deployment',
                  name: 'web',
                  namespace: 'demo',
                },
              ],
            },
          ],
          validation: { chart, renderRevision: 'old', report: [] },
        }),
        completeness: 'incomplete',
        services: [service('old', 0, { app: 'web' })],
        templates: [template('old', 1, { app: 'web' })],
      },
      after: {
        inventory: inventory('new', []),
        completeness: 'complete',
        services: [],
        templates: [],
      },
    });
    expect(incomplete.losses).toEqual([]);
  });
});
