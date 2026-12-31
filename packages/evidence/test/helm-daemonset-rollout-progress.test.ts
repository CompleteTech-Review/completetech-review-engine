import { describe, expect, it } from 'vitest';
import {
  assessHelmDaemonSetRolloutProgress,
  type HelmDaemonSetRolloutRecord,
} from '../src/helm-daemonset-rollout-progress.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '1.0.0' };
const resource = (kind = 'DaemonSet', name = 'agent', documentIndex = 0) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind,
  name,
  namespace: 'demo',
});
const inventory = (
  resources = [resource()],
  completeness: 'complete' | 'incomplete' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-1',
    completeness,
    templates: [{ path: 'templates/agent.yaml', documents: resources }],
    validation: { chart, renderRevision: 'render-1', report: [] },
  });
const record = (
  overrides: Partial<HelmDaemonSetRolloutRecord> = {},
): HelmDaemonSetRolloutRecord => ({
  renderRevision: 'render-1',
  apiVersion: 'apps/v1',
  kind: 'DaemonSet',
  name: 'agent',
  namespace: 'demo',
  updateStrategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: 0, maxUnavailable: 0 } },
  ...overrides,
});

describe('Helm DaemonSet rollout progress', () => {
  it('flags explicit integer and percentage zero allowances', () => {
    for (const rollingUpdate of [
      { maxSurge: 0, maxUnavailable: 0 },
      { maxSurge: '0%', maxUnavailable: '0%' },
    ]) {
      const result = assessHelmDaemonSetRolloutProgress({
        inventory: inventory(),
        workloads: [
          record({ desiredNodes: 3, updateStrategy: { type: 'RollingUpdate', rollingUpdate } }),
        ],
      });
      expect(result.findings.map(({ code }) => code)).toEqual(['zero-rollout-progress-allowance']);
    }
  });

  it('uses DaemonSet round-up semantics for small positive percentage allowances', () => {
    const result = assessHelmDaemonSetRolloutProgress({
      inventory: inventory(),
      workloads: [
        record({
          desiredNodes: 3,
          updateStrategy: {
            type: 'RollingUpdate',
            rollingUpdate: { maxSurge: '1%', maxUnavailable: '1%' },
          },
        }),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('does not flag when either allowance is nonzero', () => {
    for (const rollingUpdate of [
      { maxSurge: 1, maxUnavailable: 0 },
      { maxSurge: 0, maxUnavailable: 1 },
    ]) {
      const result = assessHelmDaemonSetRolloutProgress({
        inventory: inventory(),
        workloads: [record({ updateStrategy: { type: 'RollingUpdate', rollingUpdate } })],
      });
      expect(result.findings).toEqual([]);
    }
  });

  it('keeps OnDelete, defaults, and absent percentage fleet size unassessed', () => {
    const result = assessHelmDaemonSetRolloutProgress({
      inventory: inventory([
        resource(),
        resource('DaemonSet', 'defaults', 1),
        resource('DaemonSet', 'percent', 2),
      ]),
      workloads: [
        record({ updateStrategy: { type: 'OnDelete' } }),
        record({ name: 'defaults', updateStrategy: { type: 'RollingUpdate', rollingUpdate: {} } }),
        record({
          name: 'percent',
          updateStrategy: {
            type: 'RollingUpdate',
            rollingUpdate: { maxSurge: '0%', maxUnavailable: '0%' },
          },
        }),
      ],
    });
    expect(result.findings).toEqual([]);
    expect(result.unassessed.map(({ code }) => code).sort()).toEqual([
      'desired-node-count-unavailable',
      'on-delete-strategy',
    ]);
  });

  it('preserves template provenance and does not infer readiness or success', () => {
    const result = assessHelmDaemonSetRolloutProgress({
      inventory: inventory(),
      workloads: [record()],
    });
    expect(result.findings[0]).toMatchObject({
      source: { templatePath: 'templates/agent.yaml', documentIndex: 0 },
      evidenceLevel: 'static_tool',
    });
    expect(result).toMatchObject({ evidenceCeiling: 'static_tool' });
    expect(JSON.stringify(result)).not.toMatch(/ready|successful|deployed/i);
  });

  it('rejects malformed, incomplete, duplicate, and revision-mismatched inputs', () => {
    expect(() =>
      assessHelmDaemonSetRolloutProgress({
        inventory: inventory(),
        workloads: [record({ desiredNodes: -1 })],
      }),
    ).toThrow();
    expect(() =>
      assessHelmDaemonSetRolloutProgress({
        inventory: inventory(),
        workloads: [
          record({
            updateStrategy: {
              type: 'RollingUpdate',
              rollingUpdate: { maxSurge: '2.5%', maxUnavailable: 0 },
            },
          }),
        ],
      }),
    ).toThrow();
    expect(() =>
      assessHelmDaemonSetRolloutProgress({
        inventory: inventory(),
        workloads: [record(), record()],
      }),
    ).toThrow();
    expect(() =>
      assessHelmDaemonSetRolloutProgress({
        inventory: inventory(),
        workloads: [record({ renderRevision: 'render-2' })],
      }),
    ).toThrow();
    const incomplete = assessHelmDaemonSetRolloutProgress({
      inventory: inventory([resource()], 'incomplete'),
      workloads: [],
    });
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.diagnostics[0]?.code).toBe('render-unavailable');
  });
});
