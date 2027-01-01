import { describe, expect, it } from 'vitest';
import {
  HELM_CRONJOB_NAME_LIMIT,
  compareHelmCronJobNameBudget,
  type HelmCronJobRename,
} from '../src/helm-cronjob-name-budget.js';
import type {
  HelmRenderCompleteness,
  HelmTemplateInventory,
} from '../src/helm-render-inventory.js';
import type { ManifestReportEntry, ManifestResource } from '../src/manifest-validation-evidence.js';

const chart = (version = '1.0.0') => ({ name: 'scheduler', version });
const nameOfLength = (length: number, prefix = 'job-'): string =>
  `${prefix}${'a'.repeat(Math.max(0, length - prefix.length))}`.slice(0, length);

const resource = (
  documentIndex: number,
  name: string,
  options: {
    readonly apiVersion?: string;
    readonly kind?: string;
    readonly namespace?: string;
  } = {},
): ManifestResource => ({
  documentIndex,
  apiVersion: options.apiVersion ?? 'batch/v1',
  kind: options.kind ?? 'CronJob',
  name,
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
});

const template = (path: string, ...documents: ManifestResource[]): HelmTemplateInventory => ({
  path,
  documents,
});

const render = (
  templates: readonly HelmTemplateInventory[],
  options: {
    readonly version?: string;
    readonly renderRevision?: string;
    readonly completeness?: HelmRenderCompleteness;
    readonly report?: readonly ManifestReportEntry[];
  } = {},
) => {
  const c = chart(options.version);
  const renderRevision = options.renderRevision ?? 'render-1';
  return {
    chart: c,
    renderRevision,
    completeness: options.completeness ?? 'complete',
    templates,
    validation: {
      chart: c,
      renderRevision,
      report: options.report ?? [],
    },
  };
};

const compare = (
  beforeTemplates: readonly HelmTemplateInventory[],
  afterTemplates: readonly HelmTemplateInventory[],
  options: {
    readonly renames?: readonly HelmCronJobRename[];
    readonly beforeCompleteness?: HelmRenderCompleteness;
    readonly afterCompleteness?: HelmRenderCompleteness;
    readonly beforeReport?: readonly ManifestReportEntry[];
    readonly afterReport?: readonly ManifestReportEntry[];
  } = {},
) =>
  compareHelmCronJobNameBudget({
    before: render(beforeTemplates, {
      version: '1.0.0',
      renderRevision: 'rev-before',
      ...(options.beforeCompleteness === undefined
        ? {}
        : { completeness: options.beforeCompleteness }),
      ...(options.beforeReport === undefined ? {} : { report: options.beforeReport }),
    }),
    after: render(afterTemplates, {
      version: '1.1.0',
      renderRevision: 'rev-after',
      ...(options.afterCompleteness === undefined
        ? {}
        : { completeness: options.afterCompleteness }),
      ...(options.afterReport === undefined ? {} : { report: options.afterReport }),
    }),
    ...(options.renames === undefined ? {} : { renames: options.renames }),
  });

describe('Helm CronJob name budget check', () => {
  it('enforces the 52-character limit at boundary lengths 51, 52 and 53', () => {
    expect(HELM_CRONJOB_NAME_LIMIT).toBe(52);
    const len51 = nameOfLength(51, 'n51-');
    const len52 = nameOfLength(52, 'n52-');
    const len53 = nameOfLength(53, 'n53-');

    const result = compare(
      [],
      [
        template(
          'templates/cronjobs.yaml',
          resource(0, len51, { namespace: 'batch' }),
          resource(1, len52, { namespace: 'batch' }),
          resource(2, len53, { namespace: 'batch' }),
        ),
      ],
    );

    expect(result.status).toBe('complete');
    expect(result.limit).toBe(52);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.beforeChart).toEqual({
      name: 'scheduler',
      version: '1.0.0',
      renderRevision: 'rev-before',
    });
    expect(result.afterChart).toEqual({
      name: 'scheduler',
      version: '1.1.0',
      renderRevision: 'rev-after',
    });
    expect(result.preExisting).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'cronjob-name-exceeds-limit',
        reason: 'cronjob-added',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: len53,
        namespace: 'batch',
        nameLength: 53,
        limit: 52,
        overage: 1,
        before: null,
        after: {
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: len53,
          nameLength: 53,
          namespace: 'batch',
          source: { templatePath: 'templates/cronjobs.yaml', documentIndex: 2 },
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('distinguishes previously invalid names from newly added invalid names', () => {
    const existing = nameOfLength(55, 'old-');
    const added = nameOfLength(54, 'new-');

    const result = compare(
      [template('templates/old.yaml', resource(0, existing, { namespace: 'prod' }))],
      [
        template('templates/moved.yaml', resource(3, existing, { namespace: 'prod' })),
        template('templates/new.yaml', resource(1, added, { namespace: 'prod' })),
      ],
    );

    expect(result.findings.map((finding) => finding.name)).toEqual([added]);
    expect(result.preExisting).toEqual([
      {
        code: 'cronjob-name-previously-exceeds-limit',
        reason: 'unchanged-over-limit',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: existing,
        namespace: 'prod',
        nameLength: 55,
        limit: 52,
        overage: 3,
        before: {
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: existing,
          nameLength: 55,
          namespace: 'prod',
          source: { templatePath: 'templates/old.yaml', documentIndex: 0 },
        },
        after: {
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: existing,
          nameLength: 55,
          namespace: 'prod',
          source: { templatePath: 'templates/moved.yaml', documentIndex: 3 },
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('tracks caller-identified renames across valid-to-invalid and invalid-to-invalid transitions', () => {
    const shortBefore = nameOfLength(20, 'ok-');
    const longAfter = nameOfLength(53, 'long-');
    const longBefore = nameOfLength(54, 'prev-');
    const longerAfter = nameOfLength(56, 'next-');
    const fixedBefore = nameOfLength(54, 'fix-');
    const shortAfter = nameOfLength(24, 'fixed-');

    const result = compare(
      [
        template(
          'templates/jobs.yaml',
          resource(0, shortBefore, { namespace: 'ns-a' }),
          resource(1, longBefore, { namespace: 'ns-a' }),
          resource(2, fixedBefore, { namespace: 'ns-a' }),
        ),
      ],
      [
        template(
          'templates/jobs.yaml',
          resource(0, longAfter, { namespace: 'ns-a' }),
          resource(1, longerAfter, { namespace: 'ns-a' }),
          resource(2, shortAfter, { namespace: 'ns-a' }),
        ),
      ],
      {
        renames: [
          {
            from: { name: shortBefore, namespace: 'ns-a' },
            to: { name: longAfter, namespace: 'ns-a' },
          },
          {
            from: { name: longBefore, namespace: 'ns-a' },
            to: { name: longerAfter, namespace: 'ns-a' },
          },
          {
            from: { name: fixedBefore, namespace: 'ns-a' },
            to: { name: shortAfter, namespace: 'ns-a' },
          },
        ],
      },
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'cronjob-name-exceeds-limit',
      reason: 'renamed-over-limit',
      name: longAfter,
      namespace: 'ns-a',
      overage: 1,
      before: { name: shortBefore, nameLength: 20, namespace: 'ns-a' },
      after: { name: longAfter, nameLength: 53, namespace: 'ns-a' },
    });

    expect(result.preExisting).toHaveLength(1);
    expect(result.preExisting[0]).toMatchObject({
      code: 'cronjob-name-previously-exceeds-limit',
      reason: 'renamed-still-over-limit',
      name: longerAfter,
      namespace: 'ns-a',
      overage: 4,
      before: { name: longBefore, nameLength: 54, namespace: 'ns-a' },
      after: { name: longerAfter, nameLength: 56, namespace: 'ns-a' },
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores same-name objects of other kinds and preserves namespace separation', () => {
    const shared = nameOfLength(53, 'same-');

    const result = compare(
      [template('templates/ns.yaml', resource(0, shared, { namespace: 'existing' }))],
      [
        template(
          'templates/ns.yaml',
          resource(0, shared, { namespace: 'existing' }),
          resource(1, shared, { namespace: 'new-ns' }),
          resource(2, shared),
          resource(3, shared, { kind: 'Job', namespace: 'new-ns' }),
          resource(4, shared, { apiVersion: 'apps/v1', kind: 'Deployment', namespace: 'new-ns' }),
          resource(5, shared, { apiVersion: 'v1', kind: 'ConfigMap', namespace: 'new-ns' }),
        ),
      ],
    );

    expect(result.findings.map((finding) => finding.namespace)).toEqual([undefined, 'new-ns']);
    expect(result.preExisting.map((entry) => entry.namespace)).toEqual(['existing']);
  });

  it('keeps the controller limit separate from general object name validation diagnostics', () => {
    const validDnsLongCronJob = nameOfLength(53, 'dns-');

    const result = compare(
      [],
      [template('templates/cron.yaml', resource(0, validDnsLongCronJob, { namespace: 'ops' }))],
      {
        afterReport: [
          {
            path: 'templates/cron.yaml',
            documentIndex: 0,
            apiVersion: 'batch/v1',
            kind: 'CronJob',
            name: validDnsLongCronJob,
            namespace: 'ops',
            status: 'valid',
          },
        ],
      },
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.name).toBe(validDnsLongCronJob);
    expect(result.validationDiagnostics.after).toEqual([]);
  });

  it('reports static_tool findings only for supported batch/v1 CronJob versions', () => {
    const beta = nameOfLength(53, 'beta-');
    const stable = nameOfLength(53, 'v1-');

    const result = compare(
      [],
      [
        template(
          'templates/mixed.yaml',
          resource(0, beta, { apiVersion: 'batch/v1beta1', namespace: 'legacy' }),
          resource(1, stable, { apiVersion: 'batch/v1', namespace: 'current' }),
        ),
      ],
    );

    expect(result.findings.map((finding) => finding.name)).toEqual([stable]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unsupported-cronjob-version',
        revision: 'after',
        apiVersion: 'batch/v1beta1',
        kind: 'CronJob',
        name: beta,
        namespace: 'legacy',
        source: { templatePath: 'templates/mixed.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('returns inconclusive without findings for missing, incomplete or failed render evidence', () => {
    const longName = nameOfLength(53, 'over-');
    const completeRender = render([template('templates/a.yaml', resource(0, longName))]);

    const missingBefore = compareHelmCronJobNameBudget({ after: completeRender });
    expect(missingBefore.status).toBe('inconclusive');
    expect(missingBefore.findings).toEqual([]);
    expect(missingBefore.diagnostics).toEqual([
      expect.objectContaining({
        code: 'render-unavailable',
        revision: 'before',
        completeness: 'missing',
        evidenceLevel: 'static_tool',
      }),
    ]);

    const missingAfter = compareHelmCronJobNameBudget({ before: completeRender });
    expect(missingAfter.status).toBe('inconclusive');
    expect(missingAfter.findings).toEqual([]);
    expect(missingAfter.diagnostics).toEqual([
      expect.objectContaining({
        code: 'render-unavailable',
        revision: 'after',
        completeness: 'missing',
        evidenceLevel: 'static_tool',
      }),
    ]);

    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = compare([], [template('templates/a.yaml', resource(0, longName))], {
        afterCompleteness: completeness,
      });
      expect(result.status).toBe('inconclusive');
      expect(result.findings).toEqual([]);
      expect(result.diagnostics).toEqual([
        expect.objectContaining({
          code: 'render-unavailable',
          revision: 'after',
          completeness,
          evidenceLevel: 'static_tool',
        }),
      ]);
    }
  });

  it('reports duplicate CronJob identities and unresolved renames without emitting false findings', () => {
    const dup = nameOfLength(53, 'dup-');

    const result = compare(
      [],
      [
        template('templates/a.yaml', resource(0, dup, { namespace: 'ns' })),
        template('templates/b.yaml', resource(2, dup, { namespace: 'ns' })),
      ],
      {
        renames: [
          {
            from: { name: 'absent-before', namespace: 'ns' },
            to: { name: 'absent-after', namespace: 'ns' },
          },
        ],
      },
    );

    expect(result.findings).toEqual([]);
    expect(result.duplicates).toEqual([
      {
        revision: 'after',
        apiVersion: 'batch/v1',
        kind: 'CronJob',
        name: dup,
        namespace: 'ns',
        locations: [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/b.yaml', documentIndex: 2 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'unresolved-rename',
        from: { name: 'absent-before', namespace: 'ns' },
        to: { name: 'absent-after', namespace: 'ns' },
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('rejects conflicting rename declarations', () => {
    expect(() =>
      compare([], [], {
        renames: [{ from: { name: 'same' }, to: { name: 'same' } }],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare([], [], {
        renames: [
          { from: { name: 'a' }, to: { name: 'b' } },
          { from: { name: 'a' }, to: { name: 'c' } },
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compare([], [], {
        renames: [
          { from: { name: 'a' }, to: { name: 'c' } },
          { from: { name: 'b' }, to: { name: 'c' } },
        ],
      }),
    ).toThrow('invalid normalized input');
  });
});
