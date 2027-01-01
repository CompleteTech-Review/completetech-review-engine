import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareHelmContainerPortProtocols } from '../src/helm-container-port-protocol-default.js';
import type {
  HelmPortProtocolDocument,
  HelmPortProtocolRender,
} from '../src/helm-container-port-protocol-default.js';

interface FindingLabel {
  workload: { kind: string; name: string; namespace?: string };
  container: string;
  portName: string;
  fromPort: number;
  toPort: number;
  fromProtocol: 'TCP' | 'UDP';
  toProtocol: 'TCP' | 'UDP';
  changeKind: 'protocol-default' | 'number-only' | 'protocol-and-number';
}

interface CorpusCase {
  id: string;
  beforeRevision: string;
  afterRevision: string;
  before: HelmPortProtocolRender;
  after: HelmPortProtocolRender;
  labels: { findings: FindingLabel[]; unscored: boolean };
}

const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/named-port-defaults-corpus-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const canonical = (finding: FindingLabel) =>
  JSON.stringify([
    finding.workload.kind,
    finding.workload.name,
    finding.workload.namespace ?? null,
    finding.container,
    finding.portName,
    finding.fromPort,
    finding.toPort,
    finding.fromProtocol,
    finding.toProtocol,
    finding.changeKind,
  ]);

const exactOneToOne = (actual: FindingLabel[], expected: FindingLabel[]) => {
  const actualKeys = actual.map(canonical).sort();
  const expectedKeys = expected.map(canonical).sort();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((item, index) => item === expectedKeys[index])
  );
};

const classify = (finding: {
  fromPort: number;
  toPort: number;
  fromProtocol: 'TCP' | 'UDP';
  toProtocol: 'TCP' | 'UDP';
}): FindingLabel['changeKind'] => {
  const numberChanged = finding.fromPort !== finding.toPort;
  const protocolChanged = finding.fromProtocol !== finding.toProtocol;
  if (numberChanged && protocolChanged) return 'protocol-and-number';
  return numberChanged ? 'number-only' : 'protocol-default';
};

describe('named container port protocol default corpus replay', () => {
  it('matches seeded and clean labels one to one and scores conclusive observations', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
    expect(corpus.cases.every((item) => item.beforeRevision && item.afterRevision)).toBe(true);

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let unscoredCases = 0;
    for (const item of corpus.cases) {
      const result = compareHelmContainerPortProtocols({ before: item.before, after: item.after });
      if (item.labels.unscored) {
        unscoredCases += 1;
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.findings, item.id).toEqual([]);
        continue;
      }
      expect(result.status, item.id).toBe('complete');
      const actual = result.findings.map((finding) => ({
        ...finding,
        changeKind: classify(finding),
      }));
      expect(exactOneToOne(actual, item.labels.findings), item.id).toBe(true);
      const remaining = [...item.labels.findings];
      for (const finding of actual) {
        const match = remaining.findIndex((label) => canonical(label) === canonical(finding));
        if (match < 0) falsePositives += 1;
        else {
          truePositives += 1;
          remaining.splice(match, 1);
        }
      }
      falseNegatives += remaining.length;
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);
    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision,
      recall,
      unscoredCases,
    }).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCases: 1,
    });
  });

  it('keeps a revision snapshot stable when its ID is reused', () => {
    const revisions = new Map<string, HelmPortProtocolRender>();
    for (const item of corpus.cases) {
      for (const [revision, render] of [
        [item.beforeRevision, item.before],
        [item.afterRevision, item.after],
      ] as const) {
        if (revisions.has(revision)) expect(render, revision).toEqual(revisions.get(revision));
        else revisions.set(revision, render);
      }
    }
  });

  it('preserves container attribution and reports duplicate named ports as ambiguous', () => {
    const seeded = corpus.cases.find(
      (item) => item.id === 'seeded-mixed-default-and-number-changes',
    )!;
    const result = compareHelmContainerPortProtocols({
      before: seeded.before,
      after: seeded.after,
    });
    expect(result.findings.map((finding) => [finding.container, finding.portName])).toEqual([
      ['metrics', 'web'],
      ['server', 'admin'],
      ['server', 'web'],
    ]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'ambiguous-port-name',
        container: 'worker',
        portName: 'ambiguous',
        side: 'after',
      }),
      expect.objectContaining({
        code: 'ambiguous-port-name',
        container: 'worker',
        portName: 'ambiguous',
        side: 'before',
      }),
    ]);
    const api = (render: HelmPortProtocolRender) =>
      render.templates
        .flatMap((template) => template.documents)
        .find((item) => item.workload.name === 'api') as HelmPortProtocolDocument;
    expect(api(seeded.before).workload.containers.map((item) => item.name)).toEqual([
      'server',
      'metrics',
      'worker',
    ]);
    expect(api(seeded.after).workload.containers.map((item) => item.name)).toEqual([
      'server',
      'metrics',
      'worker',
    ]);
  });

  it('rejects a perturbed expected label with the corpus matcher', () => {
    const seeded = corpus.cases.find(
      (item) => item.id === 'seeded-mixed-default-and-number-changes',
    )!;
    const result = compareHelmContainerPortProtocols({
      before: seeded.before,
      after: seeded.after,
    });
    const actual = result.findings.map((finding) => ({
      ...finding,
      changeKind: classify(finding),
    }));
    const perturbed = seeded.labels.findings.map((finding, index) =>
      index === 0 ? { ...finding, container: 'metrics' } : finding,
    );
    expect(exactOneToOne(actual, seeded.labels.findings)).toBe(true);
    expect(exactOneToOne(actual, perturbed)).toBe(false);
  });
});
