import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findHelmContainerPortReferenceRegressions } from '../src/helm-container-port-references.js';
import type { HelmLifecycleRender } from '../src/helm-container-port-references.js';

interface FindingLabel {
  workload: string;
  namespace?: string;
  container: string;
  hook: string;
  portName: string;
  templatePath: string;
  documentIndex: number;
}

interface CorpusCase {
  id: string;
  beforeRevision: string;
  afterRevision: string;
  before: HelmLifecycleRender;
  after: HelmLifecycleRender;
  labels: { findings: FindingLabel[]; unscored: boolean };
}

const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/helm-lifecycle-hook-corpus-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const canonical = (finding: FindingLabel) =>
  JSON.stringify([
    finding.workload,
    finding.namespace ?? null,
    finding.container,
    finding.hook,
    finding.portName,
    finding.templatePath,
    finding.documentIndex,
  ]);

const exactOneToOne = (actual: FindingLabel[], expected: FindingLabel[]) =>
  actual.length === expected.length &&
  [...actual]
    .map(canonical)
    .sort()
    .every((item, index) => item === [...expected].map(canonical).sort()[index]);

describe('Helm lifecycle hook corpus replay', () => {
  it('matches every fixed case label one to one and scores conclusive cases', () => {
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
    expect(corpus.cases.every((item) => item.beforeRevision && item.afterRevision)).toBe(true);

    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let unscoredCases = 0;
    for (const item of corpus.cases) {
      const result = findHelmContainerPortReferenceRegressions({
        before: item.before,
        after: item.after,
      });
      if (item.labels.unscored) {
        unscoredCases += 1;
        expect(result.status, item.id).toBe('inconclusive');
        expect(result.findings, item.id).toEqual([]);
        continue;
      }
      expect(result.status, item.id).toBe('complete');
      const actual = result.findings as FindingLabel[];
      expect(
        exactOneToOne(actual, item.labels.findings),
        `${item.id}: ${JSON.stringify(actual)}`,
      ).toBe(true);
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
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCases: 1,
    });
  });

  it('uses the same snapshot whenever a revision ID is reused', () => {
    const revisions = new Map<string, HelmLifecycleRender>();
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

  it('corrects both seeded hooks while preserving the rest of the snapshot', () => {
    const corrected = corpus.cases.find((item) => item.id === 'corrected-reference')!;
    const beforeDocuments = corrected.before.templates[0]!.documents;
    const afterDocuments = corrected.after.templates[0]!.documents;
    const blueBefore = beforeDocuments.find((document) => document.namespace === 'blue')!;
    const blueAfter = afterDocuments.find((document) => document.namespace === 'blue')!;
    const serverBefore = blueBefore.containers.find((container) => container.name === 'server')!;
    const workerBefore = blueBefore.containers.find((container) => container.name === 'worker')!;
    const serverAfter = blueAfter.containers.find((container) => container.name === 'server')!;
    const workerAfter = blueAfter.containers.find((container) => container.name === 'worker')!;

    expect(serverBefore.lifecycle?.postStart).toEqual({ httpGet: { port: 'web' } });
    expect(workerBefore.lifecycle?.preStop).toEqual({ tcpSocket: { port: 'missing-destination' } });
    expect(serverAfter.lifecycle?.postStart).toEqual({ httpGet: { port: 'web-v2' } });
    expect(workerAfter.lifecycle?.preStop).toEqual({ tcpSocket: { port: 'jobs-v2' } });
    expect(corrected.after).toEqual({
      ...corrected.before,
      templates: corrected.before.templates.map((template) => ({
        ...template,
        documents: template.documents.map((document) =>
          document.namespace !== 'blue'
            ? document
            : {
                ...document,
                containers: document.containers.map((container) => {
                  if (container.name === 'server') return serverAfter;
                  if (container.name === 'worker') return workerAfter;
                  return container;
                }),
              },
        ),
      })),
    });
    expect(serverAfter).toEqual({
      ...serverBefore,
      lifecycle: { postStart: { httpGet: { port: 'web-v2' } } },
    });
    expect(workerAfter).toEqual({
      ...workerBefore,
      lifecycle: { preStop: { tcpSocket: { port: 'jobs-v2' } } },
    });
    expect(beforeDocuments.find((document) => document.namespace === 'green')).toBeDefined();
  });

  it('is independent of template, document, container, and port ordering', () => {
    const seeded = corpus.cases.find((item) => item.id === 'seeded-rename-and-hook-change');
    expect(seeded).toBeDefined();
    const reverse = (render: HelmLifecycleRender): HelmLifecycleRender => ({
      ...render,
      templates: [...render.templates].reverse().map((template) => ({
        ...template,
        documents: [...template.documents].reverse().map((document) => ({
          ...document,
          containers: [...document.containers].reverse().map((container) => ({
            ...container,
            ports: [...container.ports].reverse(),
          })),
        })),
      })),
    });
    const baseline = findHelmContainerPortReferenceRegressions({
      before: seeded!.before,
      after: seeded!.after,
    });
    const reordered = findHelmContainerPortReferenceRegressions({
      before: reverse(seeded!.before),
      after: reverse(seeded!.after),
    });
    expect([...reordered.findings].map(canonical).sort()).toEqual(
      [...baseline.findings].map(canonical).sort(),
    );
  });

  it('rejects a perturbed label with the same exact matcher used for corpus replay', () => {
    const seeded = corpus.cases.find((item) => item.id === 'seeded-rename-and-hook-change')!;
    const result = findHelmContainerPortReferenceRegressions({
      before: seeded.before,
      after: seeded.after,
    });
    const perturbed = seeded.labels.findings.map((finding, index) =>
      index === 0 ? { ...finding, documentIndex: finding.documentIndex + 1 } : finding,
    );
    expect(
      exactOneToOne(result.findings as FindingLabel[], seeded.labels.findings),
      JSON.stringify(result.findings),
    ).toBe(true);
    expect(exactOneToOne(result.findings as FindingLabel[], perturbed)).toBe(false);
  });
});
