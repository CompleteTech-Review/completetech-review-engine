import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { inspectHelmStatefulClaimTemplateDrift } from '../src/helm-stateful-claim-template-drift.js';
import type { HelmStatefulClaimRender } from '../src/helm-stateful-claim-template-drift.js';

interface Label {
  namespace: string;
  workload: string;
  container: string;
  mountPath: string;
  beforeClaimTemplate: string;
  afterClaimTemplate: string;
  firstOrdinal: number;
  lastOrdinal: number;
  beforeTemplatePath: string;
  beforeDocumentIndex: number;
  afterTemplatePath: string;
  afterDocumentIndex: number;
}
interface Case {
  id: string;
  before: HelmStatefulClaimRender;
  after: HelmStatefulClaimRender;
  labels: { findings: Label[]; unscored: boolean };
}
const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/helm-stateful-claim-template-drift-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };
const canonical = (input: unknown) => {
  const value = input as Record<string, unknown>;
  const workload = value.workload as { namespace?: string; name?: string } | undefined;
  const affected = value.affectedOrdinals as { first?: number; last?: number } | undefined;
  const beforeLocation = value.beforeLocation as
    { templatePath?: string; documentIndex?: number } | undefined;
  const afterLocation = value.afterLocation as
    { templatePath?: string; documentIndex?: number } | undefined;
  return JSON.stringify([
    value.namespace ?? workload?.namespace,
    typeof value.workload === 'string' ? value.workload : workload?.name,
    value.container,
    value.mountPath,
    value.beforeClaimTemplate,
    value.afterClaimTemplate,
    value.firstOrdinal ?? affected?.first,
    value.lastOrdinal ?? affected?.last,
    value.beforeTemplatePath ?? beforeLocation?.templatePath,
    value.beforeDocumentIndex ?? beforeLocation?.documentIndex,
    value.afterTemplatePath ?? afterLocation?.templatePath,
    value.afterDocumentIndex ?? afterLocation?.documentIndex,
  ]);
};

describe('Helm StatefulSet claim template identity drift', () => {
  it('replays exact independent clean and defect labels, keeping incomplete cases unscored', () => {
    expect(corpus.version).toBe(1);
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let unscored = 0;
    for (const item of corpus.cases) {
      const result = inspectHelmStatefulClaimTemplateDrift(item);
      if (item.labels.unscored) {
        unscored += 1;
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.findings, item.id).toEqual([]);
        continue;
      }
      expect(result.status, item.id).toBe('complete');
      const actual = result.findings as unknown as Label[];
      const expected = item.labels.findings;
      const remaining = [...expected];
      for (const f of actual) {
        const i = remaining.findIndex((label) => canonical(label) === canonical(f));
        if (i < 0) fp += 1;
        else {
          tp += 1;
          remaining.splice(i, 1);
        }
      }
      fn += remaining.length;
      expect(actual.map(canonical).sort(), item.id).toEqual(expected.map(canonical).sort());
    }
    expect({ tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn), unscored }).toEqual({
      tp: 1,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
      unscored: 2,
    });
  });

  it('does not depend on container order and reports both source locations', () => {
    const item = corpus.cases.find((entry) => entry.id === 'coordinated-rename')!;
    const reordered = {
      ...item.after,
      templates: item.after.templates.map((template) => ({
        ...template,
        documents: template.documents.map((doc) => {
          const value = doc as { spec: { template: { spec: { containers: unknown[] } } } };
          return {
            ...value,
            spec: {
              ...value.spec,
              template: {
                ...value.spec.template,
                spec: {
                  ...value.spec.template.spec,
                  containers: [...value.spec.template.spec.containers].reverse(),
                },
              },
            },
          };
        }),
      })),
    };
    const result = inspectHelmStatefulClaimTemplateDrift({ before: item.before, after: reordered });
    expect(result.findings[0]).toMatchObject({
      evidenceLevel: 'static_tool',
      affectedOrdinals: { first: 0, last: 3 },
      beforeLocation: { templatePath: 'templates/data.yaml', documentIndex: 0 },
      afterLocation: { templatePath: 'templates/data-v2.yaml', documentIndex: 0 },
    });
  });
});
