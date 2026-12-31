import { describe, expect, it } from 'vitest';
import type { AlertIngestionResult } from '../src/head-scanning-alerts.js';
import {
  correlateThreatCiEvidence,
  type ThreatOutcomeAssociation,
} from '../src/threat-ci-correlation.js';

const scope = { installationId: 12, repositoryId: 34, headSha: 'a'.repeat(40) };
const finding = (
  id: string,
  evidenceLevel: 'static_tool' | 'test_reproduced' | 'runtime_verified' = 'static_tool',
) => ({ id, headSha: scope.headSha, evidenceLevel });
const alert = (toolId: string, alertNumber: number) => ({
  identity: {
    installationId: scope.installationId,
    repositoryId: scope.repositoryId,
    toolId,
    alertNumber,
  },
  evidence: {
    format: 'sarif-2.1.0',
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tier: 1,
    tool: { name: toolId, version: '1' },
    results: [
      {
        ruleId: 'rule',
        message: 'synthetic',
        severity: 'high',
        path: 'same.ts',
        startLine: 3,
        endLine: 3,
      },
    ],
  } as const,
});
const snapshot = (...alerts: ReturnType<typeof alert>[]): AlertIngestionResult => ({
  status: 'complete',
  scope,
  alerts,
});
const assoc = (
  findingId: string,
  alertIdentity: ReturnType<typeof alert>['identity'],
  outcome: ThreatOutcomeAssociation['outcome'] = 'test_reproduced',
  verified = true,
): ThreatOutcomeAssociation => ({ findingId, alert: alertIdentity, outcome, verified });

describe('ThreatSentinel CI correlation', () => {
  it('promotes two findings at the same location only through their exact verified alert identities', () => {
    const codeql = alert('codeql', 7);
    const zap = alert('owasp-zap', 7);
    const result = correlateThreatCiEvidence({
      scope,
      snapshot: snapshot(codeql, zap),
      findings: [finding('f1'), finding('f2')],
      associations: [assoc('f1', codeql.identity), assoc('f2', zap.identity, 'runtime_verified')],
    });
    expect(result.findings.map((item) => item.finding.evidenceLevel)).toEqual([
      'test_reproduced',
      'runtime_verified',
    ]);
    expect(result.findings.every((item) => item.promoted)).toBe(true);
    expect(result.card).toBe(result.summary);
  });

  it('does not promote an alert alone, unmatched links, or negative and unverified outcomes', () => {
    const codeql = alert('codeql', 7);
    const result = correlateThreatCiEvidence({
      scope,
      snapshot: snapshot(codeql),
      findings: [finding('alone'), finding('negative'), finding('unverified')],
      associations: [
        assoc('negative', codeql.identity, 'not_reproduced'),
        assoc('unverified', codeql.identity, 'runtime_verified', false),
      ],
    });
    expect(result.findings.map((item) => [item.correlation, item.promoted])).toEqual([
      ['unmatched', false],
      ['unmatched', false],
      ['unmatched', false],
    ]);
    expect(result.findings[0]!.finding.evidenceLevel).toBe('static_tool');
  });

  it('preserves stronger evidence and withholds all promotion for incomplete or denied snapshots', () => {
    const codeql = alert('codeql', 7);
    const complete = snapshot(codeql);
    const existing = correlateThreatCiEvidence({
      scope,
      snapshot: complete,
      findings: [finding('strong', 'runtime_verified')],
      associations: [assoc('strong', codeql.identity)],
    });
    expect(existing.findings[0]!.finding.evidenceLevel).toBe('runtime_verified');
    const unknown: AlertIngestionResult = { status: 'permission_unavailable' };
    const result = correlateThreatCiEvidence({
      scope,
      snapshot: unknown,
      findings: [finding('f')],
      associations: [],
    });
    expect(result.availability).toBe('unknown');
    expect(result.findings[0]!.correlation).toBe('unknown');
  });

  it('confirms an authorized complete empty list without promotion', () => {
    const result = correlateThreatCiEvidence({
      scope,
      snapshot: snapshot(),
      findings: [finding('f')],
      associations: [],
    });
    expect(result.availability).toBe('confirmed_absence');
    expect(result.findings[0]!.correlation).toBe('absent');
    expect(result.card).toContain('No ThreatSentinel CI observations');
  });

  it('rejects duplicate findings, duplicate associations and foreign scopes', () => {
    const codeql = alert('codeql', 7);
    const base = {
      scope,
      snapshot: snapshot(codeql),
      findings: [finding('f')],
      associations: [assoc('f', codeql.identity)],
    };
    expect(() =>
      correlateThreatCiEvidence({ ...base, findings: [finding('f'), finding('f')] }),
    ).toThrow();
    expect(() =>
      correlateThreatCiEvidence({
        ...base,
        associations: [...base.associations, ...base.associations],
      }),
    ).toThrow();
    expect(() =>
      correlateThreatCiEvidence({
        ...base,
        associations: [assoc('f', { ...codeql.identity, repositoryId: 99 })],
      }),
    ).toThrow();
  });
});
