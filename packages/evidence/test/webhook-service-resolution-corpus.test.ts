import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { reviewHelmWebhookServiceLinks } from '../src/helm-webhook-service-links.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

interface Label {
  templatePath: string;
  documentIndex: number;
  webhookIndex: number;
  configurationKind: string;
  configurationName: string;
  serviceName: string;
  serviceNamespace: string;
  code: string;
  serviceSource?: { templatePath: string; documentIndex: number };
}
interface CorpusCase {
  id: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  templates: Parameters<typeof projectHelmRenderInventory>[0]['templates'];
  configurations: Parameters<typeof reviewHelmWebhookServiceLinks>[0]['configurations'];
  externalServices?: Parameters<typeof reviewHelmWebhookServiceLinks>[0]['externalServices'];
  expected: Label[];
  unresolved?: Label[];
}
const corpusPath = resolve(
  '../../fixtures/evaluation/webhook-service-resolution-corpus-v1/corpus.json',
);
const expectedIds = [
  'release-before-service-move',
  'release-after-move-and-one-webhook-update',
  'complete-render-without-external-inventory',
  'failed-render-unavailable',
];
const identity = (label: Label) => JSON.stringify(label);

function score(expected: Label[], actual: Label[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const candidate of actual) {
    const index = unmatched.findIndex((label) => identity(label) === identity(candidate));
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      unmatched.splice(index, 1);
    }
  }
  return { truePositives, falsePositives, misses: unmatched.length };
}

function label(
  diagnostic: ReturnType<typeof reviewHelmWebhookServiceLinks>['diagnostics'][number],
): Label {
  return {
    templatePath: diagnostic.templatePath,
    documentIndex: diagnostic.documentIndex,
    webhookIndex: diagnostic.webhookIndex,
    configurationKind: diagnostic.configuration.kind,
    configurationName: diagnostic.configuration.name,
    serviceName: diagnostic.service.name,
    serviceNamespace: diagnostic.service.namespace,
    code: diagnostic.code,
    ...(diagnostic.serviceSource ? { serviceSource: diagnostic.serviceSource } : {}),
  };
}

describe('Helm webhook Service resolution corpus', () => {
  it('matches independent labels one to one across normalized synthetic releases', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as {
      version: number;
      effectiveNamespace: string;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedIds);

    const expected: Label[] = [];
    const actual: Label[] = [];
    let unavailableCount = 0;
    for (const item of corpus.cases) {
      const chart = { name: 'admission-stack', version: '1.0.0' };
      const inventory = projectHelmRenderInventory({
        chart,
        renderRevision: item.id,
        completeness: item.completeness,
        templates: item.templates,
        validation: { chart, renderRevision: item.id, report: [] },
      });
      const result = reviewHelmWebhookServiceLinks({
        inventory,
        effectiveNamespace: corpus.effectiveNamespace,
        configurations: item.configurations,
        ...(item.externalServices === undefined ? {} : { externalServices: item.externalServices }),
      });
      const observed = result.diagnostics.map(label);
      if (item.unresolved) {
        unavailableCount += 1;
        expect(observed, item.id).toEqual(item.unresolved);
        expect(item.expected, item.id).toEqual([]);
        continue;
      }
      expect(score(item.expected, observed), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
      });
      expected.push(...item.expected);
      actual.push(...observed);
    }

    expect(unavailableCount).toBe(2);
    expect(score(expected, actual)).toEqual({ truePositives: 8, falsePositives: 0, misses: 0 });
  });

  it('counts missed and spurious labels instead of allowing duplicate matches', () => {
    const label: Label = {
      templatePath: 'templates/admission.yaml',
      documentIndex: 0,
      webhookIndex: 0,
      configurationKind: 'ValidatingWebhookConfiguration',
      configurationName: 'validate-orders',
      serviceName: 'admission-hook',
      serviceNamespace: 'team-b',
      code: 'webhook-service-rendered',
      serviceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
    };
    expect(score([label, { ...label, webhookIndex: 1 }], [label])).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
    });
    expect(score([label], [label, { ...label, webhookIndex: 1 }])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
