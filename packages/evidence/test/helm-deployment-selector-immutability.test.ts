import { describe, expect, it } from 'vitest';
import {
  compareHelmDeploymentSelectorImmutability,
  type HelmDeploymentObservation,
} from '../src/helm-deployment-selector-immutability.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (kind: string, name: string, namespace = 'demo', documentIndex = 0) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind,
  name,
  namespace,
});
const project = (
  revision: string,
  resources: ReturnType<typeof resource>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents: resources }],
    validation: { chart, renderRevision: revision, report: [] },
  });
const deployment = (
  name: string,
  selector: HelmDeploymentObservation['selector'],
  namespace = 'demo',
): HelmDeploymentObservation => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name,
  namespace,
  selector,
});
const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeObservations: HelmDeploymentObservation[],
  afterObservations: HelmDeploymentObservation[],
) =>
  compareHelmDeploymentSelectorImmutability({
    before,
    after,
    beforeObservations,
    afterObservations,
    renderContext: { before: 'values-v1', after: 'values-v1' },
  });

describe('Helm Deployment selector immutability', () => {
  it('reports a changed selector independently of coordinated template label edits', () => {
    const result = compare(
      project('old', [resource('Deployment', 'api')]),
      project('new', [resource('Deployment', 'api')]),
      [deployment('api', { matchLabels: { app: 'old' } })],
      [deployment('api', { matchLabels: { app: 'new' } })],
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'immutable-deployment-selector-changed',
        name: 'api',
        beforeSource: { templatePath: 'templates/workloads.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/workloads.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      }),
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('ignores template-only edits and ordering of maps and In values', () => {
    const resources = [resource('Deployment', 'api')];
    const before = deployment('api', {
      matchLabels: { app: 'api', tier: 'web' },
      matchExpressions: [{ key: 'zone', operator: 'In', values: ['east', 'west'] }],
    });
    const after = deployment('api', {
      matchLabels: { tier: 'web', app: 'api' },
      matchExpressions: [{ key: 'zone', operator: 'In', values: ['west', 'east'] }],
    });
    expect(
      compare(project('old', resources), project('new', resources), [before], [after]).findings,
    ).toEqual([]);
  });

  it('does not pair namespace moves or resource kind changes', () => {
    const moved = compare(
      project('old', [resource('Deployment', 'api', 'blue')]),
      project('new', [resource('Deployment', 'api', 'green')]),
      [deployment('api', { matchLabels: { app: 'old' } }, 'blue')],
      [deployment('api', { matchLabels: { app: 'new' } }, 'green')],
    );
    expect(moved.findings).toEqual([]);
    const changedKind = compare(
      project('old', [resource('Deployment', 'api')]),
      project('new', [resource('StatefulSet', 'api')]),
      [deployment('api', { matchLabels: { app: 'old' } })],
      [],
    );
    expect(changedKind.findings).toEqual([]);
  });

  it('rejects duplicate rendered Deployment identities', () => {
    const duplicate = project('old', [
      resource('Deployment', 'api'),
      resource('Deployment', 'api', 'demo', 1),
    ]);
    expect(() => compare(duplicate, project('new', []), [], [])).toThrow(
      'invalid normalized input',
    );
  });

  it('does not compare incomplete renders', () => {
    const resources = [resource('Deployment', 'api')];
    const result = compare(
      project('old', resources),
      project('new', resources, 'incomplete'),
      [deployment('api', { matchLabels: { app: 'old' } })],
      [deployment('api', { matchLabels: { app: 'new' } })],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);
  });
});
