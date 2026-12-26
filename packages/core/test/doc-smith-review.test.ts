import { describe, expect, it } from 'vitest';
import {
  DOC_SMITH_MAX_EVIDENCE,
  DocSmithFindingSchema,
  buildDocSmithPrompt,
  computeAgentDecision,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fp',
  agentId: 'doc-smith',
  title: 'Missing setup step',
  body: 'Document the required setup step.',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'README.md',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'missing-documentation',
  affectedAudience: 'new contributors',
  recommendation: 'Add the setup step.',
};

describe('DocSmith review contract', () => {
  it('accepts every actionable finding type at its model-output ceiling', () => {
    expect(DOC_SMITH_MAX_EVIDENCE).toEqual({
      'missing-documentation': 'model_inferred',
      'outdated-documentation': 'model_inferred',
      'broken-example': 'model_inferred',
      'onboarding-friction': 'model_inferred',
    });
    for (const findingType of Object.keys(DOC_SMITH_MAX_EVIDENCE)) {
      expect(DocSmithFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
    }
  });
  it('rejects invalid extensions, unsupported evidence and decisions', () => {
    for (const changes of [
      { findingType: 'other' },
      { agentId: 'other' },
      { status: 'resolved' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { affectedAudience: ' ' },
      { recommendation: '' },
      { verdict: 'approve' },
      { decision: 'blocking' },
    ])
      expect(DocSmithFindingSchema.safeParse({ ...finding, ...changes }).success).toBe(false);
  });
  it('leaves decisions to policy and rejects free-text verdicts at that boundary', () => {
    const parsed = DocSmithFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [parsed], verdict: 'block' })).toThrow();
  });
  it('preserves shared context as the prefix and covers the review scope', () => {
    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const messages = buildDocSmithPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const scope of [
      'READMEs',
      'API documentation',
      'examples',
      'setup instructions',
      'contributor guides',
    ])
      expect(messages[1].content).toContain(scope);
    expect(() => buildDocSmithPrompt('unbound')).toThrow();
  });
});
