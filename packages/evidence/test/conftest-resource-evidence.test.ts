import { describe, expect, it } from 'vitest';
import { projectConftestResourceEvidence } from '../src/conftest-resource-evidence.js';

const resource = (documentIndex: number, name: string, namespace = 'team-a') => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'ConfigMap',
  name,
  namespace,
});

const report = (
  documentIndex: number,
  name: string,
  ruleId: string,
  status: 'fail' | 'warn' | 'pass' | 'skip',
  namespace = 'team-a',
) => ({
  path: 'deploy/resources.yaml',
  ...resource(documentIndex, name, namespace),
  ruleId,
  status,
  toolRevision: 'conftest-0.56.0',
  policyRevision: 'policy-2026-04',
});

const input = () => ({
  toolRevision: 'conftest-0.56.0',
  policyRevision: 'policy-2026-04',
  executionAttributed: true,
  inventory: [
    {
      path: 'deploy/resources.yaml',
      resources: [
        resource(0, 'shared', 'team-a'),
        resource(1, 'shared', 'team-b'),
        resource(2, 'unreported', 'team-a'),
      ],
    },
  ],
  report: [
    report(0, 'shared', 'KSV001', 'fail', 'team-a'),
    report(0, 'shared', 'KSV002', 'warn', 'team-a'),
    report(1, 'shared', 'KSV001', 'skip', 'team-b'),
  ],
});

describe('Conftest resource evidence', () => {
  it('matches multi-document inventory identities and preserves per-rule outcomes', () => {
    const result = projectConftestResourceEvidence(input());
    expect(result.resources.map((item) => [item.name, item.namespace, item.status])).toEqual([
      ['shared', 'team-a', 'observed'],
      ['shared', 'team-b', 'observed'],
      ['unreported', 'team-a', 'missing'],
    ]);
    expect(result.resources[0]?.rules).toEqual([
      { ruleId: 'KSV001', status: 'fail', evidenceLevel: 'static_tool' },
      { ruleId: 'KSV002', status: 'warn', evidenceLevel: 'static_tool' },
    ]);
    expect(result.resources[1]?.rules).toEqual([
      { ruleId: 'KSV001', status: 'skip', evidenceLevel: 'static_tool' },
    ]);
  });

  it('does not emit static_tool evidence without attributed execution', () => {
    const result = projectConftestResourceEvidence({ ...input(), executionAttributed: false });
    expect(result.resources[0]?.rules).toEqual([
      { ruleId: 'KSV001', status: 'fail' },
      { ruleId: 'KSV002', status: 'warn' },
    ]);
  });

  it('rejects foreign resources and records conflicting duplicates without choosing a result', () => {
    const data = input();
    const result = projectConftestResourceEvidence({
      ...data,
      report: [
        ...data.report,
        report(0, 'shared', 'KSV001', 'pass', 'team-a'),
        report(4, 'foreign', 'KSV099', 'fail'),
      ],
    });
    expect(result.resources[0]?.rules).toEqual([
      { ruleId: 'KSV001', status: 'conflict' },
      { ruleId: 'KSV002', status: 'warn', evidenceLevel: 'static_tool' },
    ]);
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'conflicting-results',
      'unmatched-resource',
    ]);
  });

  it('is deterministic for shuffled input and rejects revision mismatches', () => {
    const data = input();
    expect(
      projectConftestResourceEvidence({ ...data, report: [...data.report].reverse() }),
    ).toEqual(projectConftestResourceEvidence(data));
    expect(() =>
      projectConftestResourceEvidence({
        ...data,
        report: [{ ...data.report[0]!, policyRevision: 'stale-policy' }, ...data.report.slice(1)],
      }),
    ).toThrow('revision mismatch');
  });

  it('deduplicates identical outcomes and never returns caller policy messages', () => {
    const data = input();
    const withMessage = { ...data.report[0]!, message: 'sensitive policy explanation' };
    const result = projectConftestResourceEvidence({
      ...data,
      report: [withMessage, data.report[0]!, ...data.report.slice(1)],
    });
    expect(result.resources[0]?.rules[0]?.status).toBe('fail');
    expect(JSON.stringify(result)).not.toContain('sensitive policy explanation');
  });
});
