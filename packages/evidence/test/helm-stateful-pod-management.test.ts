import { describe, expect, it } from 'vitest';
import { compareHelmStatefulPodManagement } from '../src/helm-stateful-pod-management.js';
import type {
  HelmRenderCompleteness,
  HelmTemplateInventory,
} from '../src/helm-render-inventory.js';
import type { ManifestReportEntry, ManifestResource } from '../src/manifest-validation-evidence.js';

const chart = { name: 'ledger', version: '1.0.0' };
const resource = (documentIndex: number, name: string, namespace?: string): ManifestResource => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind: 'StatefulSet',
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const template = (path: string, ...documents: ManifestResource[]): HelmTemplateInventory => ({
  path,
  documents,
});
const render = (
  templates: readonly HelmTemplateInventory[],
  policies: readonly {
    templatePath: string;
    documentIndex: number;
    podManagementPolicy?: string;
  }[],
  completeness: HelmRenderCompleteness = 'complete',
  version = chart.version,
) => ({
  inventory: {
    chart: { ...chart, version },
    renderRevision: `render-${version}`,
    completeness,
    templates,
    validation: {
      chart: { ...chart, version },
      renderRevision: `render-${version}`,
      report: [] as readonly ManifestReportEntry[],
    },
  },
  policies,
});
const observation = (
  templatePath: string,
  documentIndex: number,
  podManagementPolicy?: string,
) => ({
  templatePath,
  documentIndex,
  ...(podManagementPolicy === undefined ? {} : { podManagementPolicy }),
});
const compare = (before: ReturnType<typeof render>, after: ReturnType<typeof render>) =>
  compareHelmStatefulPodManagement({ before, after });

describe('Helm StatefulSet pod management comparison', () => {
  it('reports changes in both directions and includes locations and effective values', () => {
    const sts = [template('templates/db.yaml', resource(0, 'db', 'prod'))];
    const ordered = render(sts, [observation('templates/db.yaml', 0)]);
    const parallel = render(
      sts,
      [observation('templates/db.yaml', 0, 'Parallel')],
      'complete',
      '2.0.0',
    );

    expect(compare(ordered, parallel).changes).toEqual([
      expect.objectContaining({
        code: 'statefulset-pod-management-policy-changed',
        name: 'db',
        namespace: 'prod',
        beforePolicy: 'OrderedReady',
        afterPolicy: 'Parallel',
        before: { templatePath: 'templates/db.yaml', documentIndex: 0 },
        after: { templatePath: 'templates/db.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      }),
    ]);
    expect(compare(parallel, ordered).changes[0]).toMatchObject({
      beforePolicy: 'Parallel',
      afterPolicy: 'OrderedReady',
    });
  });

  it('treats confirmed omission and explicit OrderedReady as equivalent', () => {
    const sts = [template('templates/db.yaml', resource(0, 'db', 'prod'))];
    expect(
      compare(
        render(sts, [observation('templates/db.yaml', 0)]),
        render(sts, [observation('templates/db.yaml', 0, 'OrderedReady')]),
      ).changes,
    ).toEqual([]);
  });

  it('matches identity across renamed templates and isolates namespaces', () => {
    const before = render(
      [template('templates/old.yaml', resource(0, 'db', 'blue'), resource(1, 'db', 'green'))],
      [observation('templates/old.yaml', 0), observation('templates/old.yaml', 1)],
    );
    const after = render(
      [template('templates/new.yaml', resource(0, 'db', 'green'), resource(1, 'db', 'blue'))],
      [observation('templates/new.yaml', 0), observation('templates/new.yaml', 1, 'Parallel')],
      'complete',
      '2.0.0',
    );
    const changes = compare(before, after).changes;
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      namespace: 'blue',
      beforePolicy: 'OrderedReady',
      afterPolicy: 'Parallel',
    });
    expect(changes[0]?.before.templatePath).toBe('templates/old.yaml');
    expect(changes[0]?.after.templatePath).toBe('templates/new.yaml');
  });

  it('ignores update strategy and rolling update partition observations', () => {
    const sts = [template('templates/db.yaml', resource(0, 'db', 'prod'))];
    const before = render(sts, [observation('templates/db.yaml', 0)]);
    const after = render(sts, [observation('templates/db.yaml', 0)]);
    const withStrategyEdits = {
      ...after,
      policies: [
        {
          ...observation('templates/db.yaml', 0),
          updateStrategy: 'OnDelete',
          rollingUpdatePartition: 4,
        },
      ],
    };
    expect(compare(before, withStrategyEdits).changes).toEqual([]);
  });

  it('reports missing details and malformed policies without asserting a change', () => {
    const sts = [template('templates/db.yaml', resource(0, 'db', 'prod'))];
    const result = compare(
      render(sts, [observation('templates/db.yaml', 0)]),
      render(sts, [observation('templates/db.yaml', 0, 'Sometimes')], 'complete', '2.0.0'),
    );
    expect(result.changes).toEqual([]);
    expect(result.unassessed).toEqual([
      expect.objectContaining({ reason: 'unknown-policy', side: 'after', value: 'Sometimes' }),
    ]);
    expect(
      compare(render(sts, []), render(sts, [observation('templates/db.yaml', 0, 'Parallel')]))
        .unassessed,
    ).toEqual([expect.objectContaining({ reason: 'policy-details-unavailable', side: 'before' })]);
  });

  it('marks incomplete renders inconclusive and reports duplicate identities deterministically', () => {
    const duplicate = render(
      [
        template('templates/z.yaml', resource(1, 'db', 'prod')),
        template('templates/a.yaml', resource(0, 'db', 'prod')),
      ],
      [observation('templates/z.yaml', 1), observation('templates/a.yaml', 0, 'Parallel')],
    );
    expect(compare(duplicate, duplicate).duplicates[0]?.locations).toEqual([
      { templatePath: 'templates/a.yaml', documentIndex: 0 },
      { templatePath: 'templates/z.yaml', documentIndex: 1 },
    ]);
    const unavailable = compare(
      render(
        [template('templates/db.yaml', resource(0, 'db'))],
        [observation('templates/db.yaml', 0)],
        'incomplete',
      ),
      render(
        [template('templates/db.yaml', resource(0, 'db'))],
        [observation('templates/db.yaml', 0, 'Parallel')],
      ),
    );
    expect(unavailable.status).toBe('inconclusive');
    expect(unavailable.changes).toEqual([]);
  });
});
