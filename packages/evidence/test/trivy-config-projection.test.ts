import { describe, expect, it } from 'vitest';
import {
  projectTrivyConfig,
  TRIVY_CONFIG_PROJECTION_VERSION,
  type TrivyConfigExecution,
  type TrivyConfigObservation,
} from '../src/trivy-config-projection.js';

const execution = (overrides: Partial<TrivyConfigExecution> = {}): TrivyConfigExecution => ({
  toolName: 'trivy-config',
  toolVersion: '0.58.2',
  reviewedRevision: 'abc1234567890def',
  tier: 0,
  executionAttributed: true,
  reportComplete: true,
  ...overrides,
});

const inventory = [
  { path: 'deploy/k8s/deployment.yaml', changedRanges: [{ start: 10, end: 20 }] },
  { path: 'infra/storage/main.tf', changedRanges: [] },
];

const obs = (overrides: Partial<TrivyConfigObservation> = {}): TrivyConfigObservation => ({
  ruleId: 'KSV001',
  status: 'fail',
  severity: 'high',
  toolVersion: '0.58.2',
  reviewedRevision: 'abc1234567890def',
  class: 'config',
  location: { path: 'deploy/k8s/deployment.yaml', startLine: 12, endLine: 14 },
  ...overrides,
});

describe('Trivy config projection', () => {
  it('separates failed, passed, exception and unavailable checks and discards raw snippets', () => {
    const withSnippet = {
      ...obs({ ruleId: 'KSV001', status: 'fail', severity: 'high' }),
      snippet: 'securityContext:\n  runAsNonRoot: false',
      message: 'sensitive raw explanation',
      resolution: 'raw remediation text',
    };
    const result = projectTrivyConfig({
      execution: execution(),
      inventory,
      inventoryComplete: true,
      observations: [
        withSnippet,
        obs({
          ruleId: 'KSV002',
          status: 'pass',
          severity: 'medium',
          location: { path: 'infra/storage/main.tf', startLine: 5 },
        }),
        obs({
          ruleId: 'KSV003',
          status: 'exception',
          severity: 'low',
          location: { path: 'deploy/k8s/deployment.yaml', startLine: 25 },
        }),
        obs({
          ruleId: 'DS002',
          status: 'unavailable',
          severity: 'unknown',
          location: { path: 'deploy/k8s/deployment.yaml', startLine: 12, endLine: 14 },
        }),
      ],
    });

    expect(result.projectionVersion).toBe(TRIVY_CONFIG_PROJECTION_VERSION);
    expect(result.complete).toBe(true);
    expect(result.summary).toEqual({
      failed: 1,
      passed: 1,
      exceptions: 1,
      unavailable: 1,
      conflicts: 0,
      outOfScope: 0,
      missingLocation: 0,
    });
    expect(result.failed).toEqual([
      {
        ruleId: 'KSV001',
        status: 'fail',
        severity: 'high',
        location: { path: 'deploy/k8s/deployment.yaml', startLine: 12, endLine: 14 },
        changeMatch: 'changed_line',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.passed).toEqual([
      {
        ruleId: 'KSV002',
        status: 'pass',
        severity: 'medium',
        location: { path: 'infra/storage/main.tf', startLine: 5, endLine: 5 },
        changeMatch: 'unchanged_file',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.exceptions[0]).toEqual({
      ruleId: 'KSV003',
      status: 'exception',
      severity: 'low',
      location: { path: 'deploy/k8s/deployment.yaml', startLine: 25, endLine: 25 },
      changeMatch: 'changed_file',
    });
    expect(result.unavailable[0]).toEqual({
      ruleId: 'DS002',
      status: 'unavailable',
      severity: 'unknown',
      location: { path: 'deploy/k8s/deployment.yaml', startLine: 12, endLine: 14 },
      changeMatch: 'changed_line',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('runAsNonRoot');
    expect(serialized).not.toContain('sensitive raw explanation');
    expect(serialized).not.toContain('raw remediation text');
  });

  it('matches multi-line spans overlapping changed ranges and normalizes leading ./ paths', () => {
    const result = projectTrivyConfig({
      execution: execution(),
      inventory,
      inventoryComplete: true,
      observations: [
        obs({
          ruleId: 'AVD-KSV-0014',
          location: { path: './deploy/k8s/deployment.yaml', startLine: 8, endLine: 10 },
        }),
        obs({
          ruleId: 'AVD-KSV-0015',
          location: { path: 'deploy/k8s/deployment.yaml', startLine: 1, endLine: 9 },
        }),
      ],
    });
    expect(result.failed.map((item) => [item.ruleId, item.changeMatch])).toEqual([
      ['AVD-KSV-0015', 'changed_file'],
      ['AVD-KSV-0014', 'changed_line'],
    ]);
  });

  it('tracks paths outside inventory and missing locations without static_tool attribution', () => {
    const result = projectTrivyConfig({
      execution: execution(),
      inventory,
      inventoryComplete: true,
      observations: [
        obs({
          ruleId: 'KSV099',
          location: { path: 'other/deployment.yaml', startLine: 12 },
        }),
        {
          ruleId: 'KSV098',
          status: 'fail',
          severity: 'high',
          toolVersion: '0.58.2',
          reviewedRevision: 'abc1234567890def',
          class: 'config',
        },
        obs({
          ruleId: 'KSV097',
          location: { path: 'deploy/k8s/deployment.yaml' },
        }),
      ],
    });

    expect(result.outOfScope).toEqual([
      {
        ruleId: 'KSV099',
        status: 'fail',
        severity: 'high',
        location: { path: 'other/deployment.yaml', startLine: 12, endLine: 12 },
      },
    ]);
    expect(result.missingLocation).toEqual([
      {
        ruleId: 'KSV098',
        status: 'fail',
        severity: 'high',
      },
    ]);
    expect(result.failed).toEqual([
      {
        ruleId: 'KSV097',
        status: 'fail',
        severity: 'high',
        location: { path: 'deploy/k8s/deployment.yaml' },
        changeMatch: 'unmapped',
      },
    ]);
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'missing-line',
      'path-outside-inventory',
      'missing-location',
    ]);
  });

  it('deduplicates identical duplicates and records conflicting duplicates without choosing a winner', () => {
    const duplicate = obs({ ruleId: 'KSV001', status: 'fail', severity: 'high' });
    const result = projectTrivyConfig({
      execution: execution(),
      inventory,
      inventoryComplete: true,
      observations: [
        duplicate,
        duplicate,
        obs({ ruleId: 'KSV001', status: 'pass', severity: 'low' }),
      ],
    });

    expect(result.failed).toEqual([]);
    expect(result.passed).toEqual([]);
    expect(result.conflicts).toEqual([
      {
        ruleId: 'KSV001',
        location: { path: 'deploy/k8s/deployment.yaml', startLine: 12, endLine: 14 },
        statuses: ['fail', 'pass'],
        severities: ['high', 'low'],
        changeMatch: 'changed_line',
      },
    ]);
    expect(result.diagnostics.map((item) => item.code)).toEqual(['conflicting-results']);
  });

  it('withholds static_tool for partial reports, incomplete inventories and unattributed execution', () => {
    for (const scenario of [
      {
        execution: execution({ reportComplete: false }),
        inventoryComplete: true,
        code: 'partial-report',
      },
      { execution: execution(), inventoryComplete: false, code: 'incomplete-inventory' },
      {
        execution: execution({ executionAttributed: false }),
        inventoryComplete: true,
        code: 'unattributed-execution',
      },
    ] as const) {
      const result = projectTrivyConfig({
        execution: scenario.execution,
        inventory,
        inventoryComplete: scenario.inventoryComplete,
        observations: [obs()],
      });
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0]).not.toHaveProperty('evidenceLevel');
      expect(result.diagnostics.some((item) => item.code === scenario.code)).toBe(true);
    }
  });

  it('rejects revision mismatch, tool version mismatch, vulnerability class and unsafe paths', () => {
    expect(() =>
      projectTrivyConfig({
        execution: execution(),
        inventory,
        inventoryComplete: true,
        observations: [obs({ reviewedRevision: 'stale-rev' })],
      }),
    ).toThrow('reviewed revision mismatch');

    expect(() =>
      projectTrivyConfig({
        execution: execution(),
        inventory,
        inventoryComplete: true,
        observations: [obs({ toolVersion: '0.57.0' })],
      }),
    ).toThrow('tool version mismatch');

    expect(() =>
      projectTrivyConfig({
        execution: execution(),
        inventory,
        inventoryComplete: true,
        observations: [obs({ class: 'vulnerability' as unknown as 'config' })],
      }),
    ).toThrow('unsupported observation class');

    for (const badPath of ['../secret.yaml', '/etc/passwd', 'deploy\\k8s.yaml', 'C:/file.yaml']) {
      expect(() =>
        projectTrivyConfig({
          execution: execution(),
          inventory,
          inventoryComplete: true,
          observations: [obs({ location: { path: badPath, startLine: 1 } })],
        }),
      ).toThrow('invalid observation location');
    }

    expect(() =>
      projectTrivyConfig({
        execution: execution({ toolName: 'trivy-fs' as unknown as 'trivy-config' }),
        inventory,
        inventoryComplete: true,
        observations: [],
      }),
    ).toThrow('invalid Trivy config execution metadata');

    expect(() =>
      projectTrivyConfig({
        execution: execution({ tier: 1 as unknown as 0 }),
        inventory,
        inventoryComplete: true,
        observations: [],
      }),
    ).toThrow('invalid Trivy config execution metadata');
  });

  it('produces deterministic output regardless of observation order', () => {
    const observations = [
      obs({
        ruleId: 'KSV001',
        status: 'fail',
        location: { path: 'deploy/k8s/deployment.yaml', startLine: 12 },
      }),
      obs({
        ruleId: 'KSV002',
        status: 'pass',
        location: { path: 'infra/storage/main.tf', startLine: 5 },
      }),
      obs({
        ruleId: 'KSV003',
        status: 'exception',
        location: { path: 'deploy/k8s/deployment.yaml', startLine: 15 },
      }),
    ];
    expect(
      projectTrivyConfig({
        execution: execution(),
        inventory,
        inventoryComplete: true,
        observations: [...observations].reverse(),
      }),
    ).toEqual(
      projectTrivyConfig({
        execution: execution(),
        inventory,
        inventoryComplete: true,
        observations,
      }),
    );
  });
});
