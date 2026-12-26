import { describe, expect, it } from 'vitest';
import {
  SIGNAL_WATCH_MAX_EVIDENCE,
  SignalWatchFindingSchema,
  buildSignalWatchPrompt,
  computeAgentDecision,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'signal-watch',
  title: 'Missing error log',
  body: 'Record the failed operation with a correlation identifier.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/service.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'missing-telemetry',
  signal: 'error log',
};

describe('SignalWatch review contract', () => {
  it('accepts all actionable types and publishes their evidence ceilings', () => {
    expect(SIGNAL_WATCH_MAX_EVIDENCE).toEqual({
      'missing-telemetry': 'runtime_verified',
      'untraceable-error': 'runtime_verified',
      'inadequate-alert': 'runtime_verified',
    });
    for (const findingType of Object.keys(SIGNAL_WATCH_MAX_EVIDENCE))
      expect(SignalWatchFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
  });
  it('rejects unsupported fields, verdicts, identity and evidence claims', () => {
    for (const extra of [
      { findingType: 'other' },
      { signal: ' ' },
      { agentId: 'other' },
      { status: 'resolved' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { verdict: 'approve' },
      { decision: 'blocking' },
    ])
      expect(SignalWatchFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    const parsed = SignalWatchFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [parsed], verdict: 'block' })).toThrow();
  });
  it('preserves the context prefix and covers the five review areas', () => {
    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const messages = buildSignalWatchPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const area of ['logs', 'metrics', 'distributed traces', 'health endpoints', 'alert rules'])
      expect(messages[1].content).toContain(area);
    expect(() => buildSignalWatchPrompt('unbound')).toThrow();
  });
});
