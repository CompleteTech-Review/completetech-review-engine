import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectHelmStatefulClaimMounts } from '../src/helm-stateful-claim-mounts.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

type Label = {
  code: string;
  documentIndex: number;
  name: string;
  namespace: string;
  claimName?: string;
};
type Case = {
  id: string;
  templatePath: string;
  inventory: Array<{ apiVersion: string; kind: string; name: string; namespace: string }>;
  documents: unknown[];
  expectedFindings: Label[];
  expectedDiagnostics: Label[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/stateful-claim-consumer-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: Case[] };
const chart = { name: 'stateful-claim-fixture', version: '1.0.0' };

function replay(testCase: Case) {
  const inventory = projectHelmRenderInventory({
    chart,
    renderRevision: `fixture-${testCase.id}`,
    completeness: 'complete',
    templates: [
      {
        path: testCase.templatePath,
        documents: testCase.inventory.map((resource, documentIndex) => ({
          ...resource,
          documentIndex,
        })),
      },
    ],
    validation: { chart, renderRevision: `fixture-${testCase.id}`, report: [] },
  });
  return inspectHelmStatefulClaimMounts({
    inventory,
    templates: [{ path: testCase.templatePath, documents: testCase.documents }],
  });
}

function findingLabel(value: {
  code: string;
  documentIndex: number;
  resource: { name: string; namespace?: string };
  claimName: string;
}): Label {
  return {
    code: value.code,
    documentIndex: value.documentIndex,
    name: value.resource.name,
    namespace: value.resource.namespace ?? '',
    claimName: value.claimName,
  };
}
function diagnosticLabel(value: {
  code: string;
  documentIndex?: number;
  resource?: { name: string; namespace?: string };
  claimName?: string;
}): Label {
  return {
    code: value.code,
    documentIndex: value.documentIndex ?? -1,
    name: value.resource?.name ?? '',
    namespace: value.resource?.namespace ?? '',
    ...(value.claimName === undefined ? {} : { claimName: value.claimName }),
  };
}
function key(label: Label) {
  return JSON.stringify([
    label.code,
    label.documentIndex,
    label.name,
    label.namespace,
    label.claimName ?? '',
  ]);
}
function score(expected: Label[], actual: Label[]) {
  const remaining = new Map<string, number>();
  for (const label of expected) remaining.set(key(label), (remaining.get(key(label)) ?? 0) + 1);
  let matched = 0;
  let extra = 0;
  for (const label of actual) {
    const labelKey = key(label);
    const count = remaining.get(labelKey) ?? 0;
    if (count > 0) {
      matched += 1;
      remaining.set(labelKey, count - 1);
    } else extra += 1;
  }
  const miss = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    matched,
    extra,
    miss,
    precision: actual.length === 0 ? 1 : matched / actual.length,
    recall: expected.length === 0 ? 1 : matched / expected.length,
  };
}

describe('versioned StatefulSet claim consumer corpus v1', () => {
  it('replays the stable cases against independent finding and diagnostic labels', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'shared-claim-names-and-consumer-kinds',
      'duplicate-collision-and-unaffected-workload',
      'swapped-inventory-document-identities',
      'malformed-inventory-keeps-other-workload-provable',
    ]);

    const expected = corpus.cases.flatMap((testCase) => testCase.expectedFindings);
    const actual: Label[] = [];
    for (const testCase of corpus.cases) {
      const result = replay(testCase);
      const findings = result.findings.map(findingLabel);
      const diagnostics = result.diagnostics.map(diagnosticLabel);
      expect(score(testCase.expectedFindings, findings), testCase.id).toMatchObject({
        extra: 0,
        miss: 0,
        precision: 1,
        recall: 1,
      });
      expect(diagnostics, testCase.id).toEqual(testCase.expectedDiagnostics);
      actual.push(...findings);
    }
    expect(score(expected, actual)).toEqual({
      matched: 5,
      extra: 0,
      miss: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('detects one missing and one extra when a hand label is corrupted', () => {
    const testCase = corpus.cases[0]!;
    const result = replay(testCase);
    const actual = result.findings.map(findingLabel);
    const corrupted = testCase.expectedFindings.map((label, index) =>
      index === 0 ? { ...label, claimName: 'wrong-claim-label' } : label,
    );
    expect(score(corrupted, actual)).toEqual({
      matched: 0,
      extra: 1,
      miss: 1,
      precision: 0,
      recall: 0,
    });
  });
});
