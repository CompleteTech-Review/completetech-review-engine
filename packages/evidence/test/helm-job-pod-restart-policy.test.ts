import { describe, expect, it } from 'vitest';
import { compareHelmJobPodRestartPolicy } from '../src/helm-job-pod-restart-policy.js';

const doc = (
  kind: 'Job' | 'CronJob' | 'Deployment',
  name: string,
  policy?: string,
  failure = false,
  index = 0,
): {
  documentIndex: number;
  apiVersion: string;
  kind: 'Job' | 'CronJob' | 'Deployment';
  name: string;
  namespace: string;
  spec?: unknown;
} => ({
  documentIndex: index,
  apiVersion: 'batch/v1',
  kind,
  name,
  namespace: 'demo',
  spec:
    kind === 'CronJob'
      ? {
          jobTemplate: {
            spec: {
              template: {
                spec: {
                  ...(policy === undefined ? {} : { restartPolicy: policy }),
                  ...(failure ? { podFailurePolicy: { rules: [] } } : {}),
                },
              },
            },
          },
        }
      : {
          template: {
            spec: {
              ...(policy === undefined ? {} : { restartPolicy: policy }),
              ...(failure ? { podFailurePolicy: { rules: [] } } : {}),
            },
          },
        },
});
const rev = (
  documents: ReturnType<typeof doc>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => ({
  chart: { name: 'batch', version: '1.0.0' },
  renderRevision: 'abc123',
  completeness,
  templates: [{ path: 'templates/jobs.yaml', documents }],
});
const compare = (before: ReturnType<typeof rev>, after: ReturnType<typeof rev>) =>
  compareHelmJobPodRestartPolicy({ before, after });

describe('Helm Job pod restart policy evidence', () => {
  it('finds a direct Job policy loss and gives its exact field coordinate', () => {
    const result = compare(
      rev([doc('Job', 'migrate', 'Never')]),
      rev([doc('Job', 'migrate', 'Always')]),
    );
    expect(result.findings).toEqual([
      {
        code: 'allowed-restart-policy-lost',
        apiVersion: 'batch/v1',
        kind: 'Job',
        name: 'migrate',
        namespace: 'demo',
        beforePolicy: 'Never',
        afterPolicy: 'Always',
        podFailurePolicyPresent: false,
        source: {
          templatePath: 'templates/jobs.yaml',
          documentIndex: 0,
          fieldPath: 'spec.template.spec.restartPolicy',
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('finds nested CronJob loss and omitted policy after an allowed OnFailure policy', () => {
    const result = compare(
      rev([doc('CronJob', 'nightly', 'OnFailure')]),
      rev([doc('CronJob', 'nightly')]),
    );
    expect(result.findings[0]).toMatchObject({
      kind: 'CronJob',
      beforePolicy: 'OnFailure',
      source: { fieldPath: 'spec.jobTemplate.spec.template.spec.restartPolicy' },
    });
    expect(result.findings[0]).not.toHaveProperty('afterPolicy');
  });
  it('requires Never when podFailurePolicy is present', () => {
    const result = compare(
      rev([doc('Job', 'retry', 'OnFailure')]),
      rev([doc('Job', 'retry', 'OnFailure', true)]),
    );
    expect(result.findings).toMatchObject([
      { afterPolicy: 'OnFailure', podFailurePolicyPresent: true },
    ]);
  });
  it('accepts valid transitions and ignores unrelated Deployment defaults', () => {
    expect(
      compare(rev([doc('Job', 'migrate', 'Always')]), rev([doc('Job', 'migrate', 'Never')]))
        .findings,
    ).toEqual([]);
    expect(
      compare(rev([doc('Deployment', 'web', 'Never')]), rev([doc('Deployment', 'web', 'Always')]))
        .findings,
    ).toEqual([]);
  });
  it('reports missing template data and suppresses evidence for incomplete inventories', () => {
    const missing = { ...doc('Job', 'migrate', 'Never'), spec: undefined };
    expect(
      compare(rev([doc('Job', 'migrate', 'Never')]), rev([missing])).diagnostics,
    ).toMatchObject([{ code: 'template-data-unavailable', revision: 'after' }]);
    expect(
      compare(
        rev([doc('Job', 'migrate', 'Never')]),
        rev([doc('Job', 'migrate', 'Always')], 'incomplete'),
      ),
    ).toEqual({
      findings: [],
      diagnostics: [{ code: 'render-unavailable', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });
  });
  it('does not assess duplicate identities in either inventory', () => {
    const result = compare(
      rev([doc('Job', 'same', 'Never')]),
      rev([doc('Job', 'same', 'Always'), doc('Job', 'same', 'Always', false, 1)]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'ambiguous-resource-identity',
      'ambiguous-resource-identity',
    ]);
  });
});
