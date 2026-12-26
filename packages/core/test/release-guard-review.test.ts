import { describe, expect, it } from 'vitest';
import {
  RELEASE_GUARD_MAX_EVIDENCE,
  ReleaseGuardFindingSchema,
  buildReleaseGuardPrompt,
  computeAgentDecision,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'release-guard',
  title: 'Removed export',
  body: 'Restore the export or provide a migration.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/index.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'breaking-change',
  affectedSurface: 'package export',
};

describe('ReleaseGuard review contract', () => {
  it('validates each actionable type and declares its evidence ceiling', () => {
    expect(RELEASE_GUARD_MAX_EVIDENCE).toEqual({
      'breaking-change': 'runtime_verified',
      'versioning-error': 'runtime_verified',
      'rollout-risk': 'runtime_verified',
    });
    for (const findingType of Object.keys(RELEASE_GUARD_MAX_EVIDENCE))
      expect(ReleaseGuardFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
  });
  it('rejects invalid identity, unsupported evidence and free-text decisions', () => {
    for (const extra of [
      { findingType: 'other' },
      { affectedSurface: ' ' },
      { agentId: 'other' },
      { status: 'resolved' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { verdict: 'approve' },
      { decision: 'blocking' },
    ])
      expect(ReleaseGuardFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    const parsed = ReleaseGuardFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [parsed], verdict: 'block' })).toThrow();
  });
  it('preserves shared context and instructs on all review areas', () => {
    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const messages = buildReleaseGuardPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const area of [
      'public APIs',
      'package exports',
      'schema changes',
      'versioning',
      'migrations',
      'rollout plans',
    ])
      expect(messages[1].content).toContain(area);
    expect(() => buildReleaseGuardPrompt('unbound')).toThrow();
  });
});
