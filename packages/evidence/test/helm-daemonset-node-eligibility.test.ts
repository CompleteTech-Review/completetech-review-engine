import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareHelmDaemonSetNodeEligibility } from '../src/helm-daemonset-node-eligibility.js';

const chart = { name: 'synthetic', version: '1.0.0' };
const render = (
  rev: string,
  selector: Record<string, string>,
  opts: {
    complete?: boolean;
    unsupported?: boolean;
    name?: string;
    namespace?: string;
    templatePath?: string;
    documentIndex?: number;
  } = {},
) => ({
  chart,
  renderRevision: rev,
  completeness: opts.complete === false ? ('incomplete' as const) : ('complete' as const),
  templates: [
    {
      path: opts.templatePath ?? 'templates/agent.yaml',
      documents: Array.from({ length: (opts.documentIndex ?? 0) + 1 }, (_, documentIndex) => ({
        documentIndex,
        apiVersion: 'apps/v1',
        kind: 'DaemonSet',
        name: opts.name ?? 'agent',
        namespace: opts.namespace ?? 'ops',
      })),
    },
  ],
  validation: { chart, renderRevision: rev, report: [] },
  workloads: [
    {
      apiVersion: 'apps/v1',
      kind: 'DaemonSet' as const,
      name: opts.name ?? 'agent',
      namespace: opts.namespace ?? 'ops',
      source: {
        templatePath: opts.templatePath ?? 'templates/agent.yaml',
        documentIndex: opts.documentIndex ?? 0,
      },
      nodeSelector: selector,
      unsupportedPlacement: opts.unsupported ?? false,
    },
  ],
});
const nodes = {
  complete: true,
  nodes: [
    { id: 'node-a', labels: { zone: 'west', pool: 'blue', empty: '' } },
    { id: 'node-b', labels: { zone: 'east', pool: 'green' } },
    { id: 'node-c', labels: {} },
  ],
};

describe('Helm DaemonSet node eligibility', () => {
  it('reports exact lost and gained nodes when selector values change with unchanged counts', () => {
    const result = compareHelmDaemonSetNodeEligibility({
      before: render('before', { pool: 'blue' }),
      after: render('after', { pool: 'green' }),
      inventory: nodes,
    });
    expect(result.status).toBe('complete');
    expect(result.comparisons[0]).toMatchObject({
      lostNodeIds: ['node-a'],
      gainedNodeIds: ['node-b'],
      newlyUnmatchedKeys: [],
    });
  });
  it('treats an empty selector as matching all and exposes missing versus empty label distinctions', () => {
    const result = compareHelmDaemonSetNodeEligibility({
      before: render('before', { empty: '' }),
      after: render('after', {}),
      inventory: nodes,
    });
    expect(result.comparisons[0]).toMatchObject({
      lostNodeIds: [],
      gainedNodeIds: ['node-b', 'node-c'],
      newlyUnmatchedKeys: [],
    });
  });
  it('rejects duplicate node IDs and makes incomplete inventories inconclusive', () => {
    expect(() =>
      compareHelmDaemonSetNodeEligibility({
        before: render('before', {}),
        after: render('after', {}),
        inventory: { complete: true, nodes: [nodes.nodes[0]!, nodes.nodes[0]!] },
      }),
    ).toThrow('invalid normalized input');
    const result = compareHelmDaemonSetNodeEligibility({
      before: render('before', {}),
      after: render('after', {}),
      inventory: { ...nodes, complete: false },
    });
    expect(result.status).toBe('inconclusive');
    expect(result.comparisons).toEqual([]);
    const unmatched = compareHelmDaemonSetNodeEligibility({
      before: render('before', {}),
      after: { ...render('after', {}), workloads: [] },
      inventory: nodes,
    });
    expect(unmatched.comparisons[0]).toMatchObject({
      status: 'inconclusive',
      lostNodeIds: [],
      gainedNodeIds: [],
    });
  });
  it('keeps namespaces separate, attributes provenance, and marks unsupported placement inconclusive', () => {
    const before = {
      ...render('before', { pool: 'blue' }),
      templates: [
        {
          path: 'templates/agent.yaml',
          documents: [
            ...render('before', { pool: 'blue' }).templates[0]!.documents,
            {
              documentIndex: 1,
              apiVersion: 'apps/v1',
              kind: 'DaemonSet',
              name: 'agent',
              namespace: 'system',
            },
          ],
        },
      ],
      workloads: [
        render('before', { pool: 'blue' }).workloads[0]!,
        render(
          'before',
          { pool: 'green' },
          { namespace: 'system', name: 'agent', documentIndex: 1 },
        ).workloads[0]!,
      ],
    };
    const after = {
      ...render('after', { pool: 'blue' }),
      templates: [
        {
          path: 'templates/agent.yaml',
          documents: [
            ...render('after', { pool: 'blue' }).templates[0]!.documents,
            {
              documentIndex: 1,
              apiVersion: 'apps/v1',
              kind: 'DaemonSet',
              name: 'agent',
              namespace: 'system',
            },
          ],
        },
      ],
      workloads: [
        render('after', { pool: 'blue' }).workloads[0]!,
        render(
          'after',
          { pool: 'green' },
          { namespace: 'system', name: 'agent', documentIndex: 1, unsupported: true },
        ).workloads[0]!,
      ],
    };
    const result = compareHelmDaemonSetNodeEligibility({ before, after, inventory: nodes });
    expect(result.comparisons.map((x) => [x.workload.namespace, x.status])).toEqual([
      ['ops', 'complete'],
      ['system', 'inconclusive'],
    ]);
    expect(result.comparisons[0]?.workload.templatePath).toBe('templates/agent.yaml');
  });
  it('replays the fixed corpus against independent clean and defect labels', () => {
    const corpus = JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL(
            '../../../fixtures/evaluation/helm-daemonset-node-eligibility-v1/corpus.json',
            import.meta.url,
          ),
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        before: Parameters<typeof compareHelmDaemonSetNodeEligibility>[0]['before'];
        after: Parameters<typeof compareHelmDaemonSetNodeEligibility>[0]['after'];
        inventory: Parameters<typeof compareHelmDaemonSetNodeEligibility>[0]['inventory'];
        expected: unknown;
        unknown: boolean;
      }[];
    };
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let unknown = 0;
    const witness = (workload: unknown, direction: string, nodeId: string) =>
      JSON.stringify([workload, direction, nodeId]);
    for (const item of corpus.cases) {
      const result = compareHelmDaemonSetNodeEligibility(item);
      if (item.unknown) {
        unknown++;
        expect(result.status, item.id).toBe('inconclusive');
        continue;
      }
      const actual = result.comparisons.map(
        ({ workload, lostNodeIds, gainedNodeIds, newlyUnmatchedKeys }) => ({
          workload,
          lostNodeIds,
          gainedNodeIds,
          newlyUnmatchedKeys,
        }),
      );
      expect(actual, item.id).toEqual(item.expected);
      const expectedWitnesses = (
        item.expected as { workload: unknown; lostNodeIds: string[]; gainedNodeIds: string[] }[]
      ).flatMap((x) => [
        ...x.lostNodeIds.map((id) => witness(x.workload, 'lost', id)),
        ...x.gainedNodeIds.map((id) => witness(x.workload, 'gained', id)),
      ]);
      const actualWitnesses = result.comparisons.flatMap((x) => [
        ...x.lostNodeIds.map((id) => witness(x.workload, 'lost', id)),
        ...x.gainedNodeIds.map((id) => witness(x.workload, 'gained', id)),
      ]);
      const remaining = [...expectedWitnesses];
      for (const itemWitness of actualWitnesses) {
        const index = remaining.indexOf(itemWitness);
        if (index < 0) fp++;
        else {
          tp++;
          remaining.splice(index, 1);
        }
      }
      fn += remaining.length;
    }
    expect({ tp, fp, fn, unknown, precision: tp / (tp + fp), recall: tp / (tp + fn) }).toEqual({
      tp: 2,
      fp: 0,
      fn: 0,
      unknown: 1,
      precision: 1,
      recall: 1,
    });
  });
});
