import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import { projectHelmSchemaVersionCoverage } from '../src/helm-schema-version-coverage.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (documentIndex: number, name: string, namespace: string) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name,
  namespace,
});

const render = (
  options: {
    completeness?: 'complete' | 'incomplete' | 'failed';
    report?: Array<{
      path: string;
      documentIndex: number;
      apiVersion: string;
      kind: string;
      name: string;
      namespace?: string;
      status: 'valid' | 'invalid' | 'skipped' | 'unsupported-schema';
      schemaVersion?: string;
    }>;
  } = {},
) => {
  const documents = [resource(0, 'api', 'blue'), resource(1, 'api', 'green')];
  return projectHelmRenderInventory({
    chart,
    renderRevision: 'render-12',
    completeness: options.completeness ?? 'complete',
    templates: [{ path: 'templates/workloads.yaml', documents }],
    validation: {
      chart,
      renderRevision: 'render-12',
      report: options.report ?? [],
    },
  });
};

const expected = (schemaVersion: string) => [
  { apiVersion: 'apps/v1', kind: 'Deployment', schemaVersion },
];

describe('Helm schema version coverage', () => {
  it('compares one chart render against separate schema inventories and keeps source identity', () => {
    const projected = render({
      report: [
        {
          path: 'templates/workloads.yaml',
          ...resource(0, 'api', 'blue'),
          status: 'valid',
          schemaVersion: '1.30.0',
        },
        {
          path: 'templates/workloads.yaml',
          ...resource(1, 'api', 'green'),
          status: 'invalid',
          schemaVersion: '1.29.0',
        },
      ],
    });
    const result = projectHelmSchemaVersionCoverage({
      render: projected,
      schemaInventories: [
        { id: 'stable', expected: expected('1.30.0') },
        { id: 'next', expected: expected('1.29.0') },
      ],
    });
    expect(
      result.resources.map((item) => [
        item.schemaInventoryId,
        item.name,
        item.namespace,
        item.documentIndex,
        item.validationStatus,
        item.observedSchemaVersion,
        item.versionStatus,
        item.chart,
        item.renderRevision,
        item.templatePath,
      ]),
    ).toEqual([
      [
        'next',
        'api',
        'blue',
        0,
        'valid',
        '1.30.0',
        'mismatch',
        chart,
        'render-12',
        'templates/workloads.yaml',
      ],
      [
        'next',
        'api',
        'green',
        1,
        'invalid',
        '1.29.0',
        'match',
        chart,
        'render-12',
        'templates/workloads.yaml',
      ],
      [
        'stable',
        'api',
        'blue',
        0,
        'valid',
        '1.30.0',
        'match',
        chart,
        'render-12',
        'templates/workloads.yaml',
      ],
      [
        'stable',
        'api',
        'green',
        1,
        'invalid',
        '1.29.0',
        'mismatch',
        chart,
        'render-12',
        'templates/workloads.yaml',
      ],
    ]);
  });

  it('distinguishes missing expectations and schema evidence from validation verdicts', () => {
    const result = projectHelmSchemaVersionCoverage({
      render: render({
        report: [
          {
            path: 'templates/workloads.yaml',
            ...resource(0, 'api', 'blue'),
            status: 'skipped',
          },
        ],
      }),
      schemaInventories: [
        { id: 'expected', expected: expected('1.30.0') },
        { id: 'missing', expected: [] },
      ],
    });
    expect(
      result.resources.map((item) => [
        item.schemaInventoryId,
        item.namespace,
        item.validationStatus,
        item.versionStatus,
      ]),
    ).toEqual([
      ['expected', 'blue', 'skipped', 'missing-observation'],
      ['expected', 'green', 'unknown', 'missing-observation'],
      ['missing', 'blue', 'skipped', 'missing-expectation'],
      ['missing', 'green', 'unknown', 'missing-expectation'],
    ]);
  });

  it('preserves skipped, unsupported, unmatched and conflicting validation results', () => {
    const result = projectHelmSchemaVersionCoverage({
      render: render({
        report: [
          {
            path: 'templates/workloads.yaml',
            ...resource(0, 'api', 'blue'),
            status: 'skipped',
          },
          {
            path: 'templates/workloads.yaml',
            ...resource(1, 'api', 'green'),
            status: 'unsupported-schema',
            schemaVersion: '1.31.0',
          },
          {
            path: 'orphan.yaml',
            ...resource(2, 'ghost', 'default'),
            status: 'valid',
            schemaVersion: '1.30.0',
          },
          {
            path: 'templates/workloads.yaml',
            ...resource(0, 'api', 'blue'),
            status: 'valid',
            schemaVersion: '1.30.0',
          },
        ],
      }),
      schemaInventories: [{ id: 'one', expected: expected('1.30.0') }],
    });
    expect(result.resources.map((item) => [item.validationStatus, item.versionStatus])).toEqual([
      ['conflict', 'conflicting-result'],
      ['unsupported-schema', 'mismatch'],
    ]);
    expect(result.validationDiagnostics.map((item) => item.code)).toEqual([
      'conflicting-results',
      'unmatched-result',
    ]);
  });

  it('marks incomplete renders and rejects invalid or unbounded schema inventories', () => {
    const incomplete = projectHelmSchemaVersionCoverage({
      render: render({ completeness: 'incomplete' }),
      schemaInventories: [{ id: 'one', expected: expected('1.30.0') }],
    });
    expect(incomplete.completeness).toBe('incomplete');
    expect(incomplete.diagnostics).toEqual([
      { code: 'render-unavailable', evidenceLevel: 'static_tool' },
    ]);
    expect(incomplete.resources).toHaveLength(0);
    expect(() =>
      projectHelmSchemaVersionCoverage({
        render: render(),
        schemaInventories: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      projectHelmSchemaVersionCoverage({
        render: render(),
        schemaInventories: [
          { id: 'one', expected: expected('1.30.0') },
          { id: 'one', expected: [] },
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      projectHelmSchemaVersionCoverage({
        render: render(),
        schemaInventories: Array(11).fill({ id: 'many', expected: [] }),
      }),
    ).toThrow('invalid normalized input');
  });
});
