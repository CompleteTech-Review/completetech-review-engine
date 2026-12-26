import { describe, expect, it } from 'vitest';
import {
  FRONTEND_FORGE_MAX_EVIDENCE,
  FrontendForgeFindingSchema,
  FrontendForgeResponseSchema,
  buildFrontendForgePrompt,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'frontend-forge',
  title: 'Stale state',
  body: 'The update uses stale state.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/view.tsx',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'state-management',
  recommendation: 'Use a functional update.',
};

describe('FrontendForge review contract', () => {
  it('accepts each mapped finding and an empty response', () => {
    expect(Object.keys(FRONTEND_FORGE_MAX_EVIDENCE)).toEqual([
      'state-management',
      'lifecycle-defect',
      'component-defect',
      'framework-specific-fix',
    ]);
    for (const findingType of Object.keys(FRONTEND_FORGE_MAX_EVIDENCE)) {
      expect(
        FRONTEND_FORGE_MAX_EVIDENCE[findingType as keyof typeof FRONTEND_FORGE_MAX_EVIDENCE],
      ).toBe('model_inferred');
      expect(FrontendForgeFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
    }
    expect(FrontendForgeResponseSchema.safeParse({ findings: [] }).success).toBe(true);
    expect(FrontendForgeResponseSchema.safeParse({ findings: [finding] }).success).toBe(true);
  });
  it('rejects unsupported evidence, malformed findings and decisions at both boundaries', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { recommendation: ' ' },
      { verdict: 'approve' },
      { decision: 'approve' },
    ])
      expect(FrontendForgeFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    for (const response of [
      { findings: [], verdict: 'approve' },
      { findings: [], decision: 'pass' },
      { findings: [{ ...finding, verdict: 'pass' }] },
      { findings: Array(101).fill(finding) },
    ])
      expect(FrontendForgeResponseSchema.safeParse(response).success).toBe(false);
  });
  it('uses the same unchanged context as the prefix for different reviews', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const messages = buildFrontendForgePrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const subject of [
      'components',
      'state management',
      'hooks',
      'rendering',
      'routing',
      'client-side data',
    ]) {
      expect(messages[1].content).toContain(subject);
    }
    expect(() => buildFrontendForgePrompt('unbound')).toThrow();
  });
});
