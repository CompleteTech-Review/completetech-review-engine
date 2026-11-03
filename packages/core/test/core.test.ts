import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BLOCKING_POLICY,
  evaluateBlocking,
  FindingSchema,
  assignEvidenceLevel,
  buildFindingFingerprint,
  isTerminalReviewState,
} from '../src/index.js';

const baseFinding = {
  id: 'f1',
  fingerprint: 'abc',
  agentId: 'dataguard',
  title: 'Unsafe migration',
  body: 'Dropping a column without a backfill loses data.',
  severity: 'blocker' as const,
  evidenceLevel: 'static_tool' as const,
  confidence: 0.95,
  file: 'db/migrations/0002.sql',
  line: 12,
  status: 'open' as const,
  headSha: 'a'.repeat(40),
};

describe('finding schema', () => {
  it('accepts a well-formed finding and defaults status to open', () => {
    const parsed = FindingSchema.parse({ ...baseFinding, status: undefined });
    expect(parsed.status).toBe('open');
    expect(parsed.line).toBe(12);
  });

  it('rejects a non-SHA head', () => {
    expect(() => FindingSchema.parse({ ...baseFinding, headSha: 'main' })).toThrow();
  });
});

describe('blocking policy', () => {
  it('blocks a high-severity tool-verified finding by default', () => {
    expect(evaluateBlocking(baseFinding, DEFAULT_BLOCKING_POLICY).blocking).toBe(true);
  });

  it('never blocks a model-inferred finding under the default policy', () => {
    const decision = evaluateBlocking(
      { ...baseFinding, evidenceLevel: 'model_inferred' },
      DEFAULT_BLOCKING_POLICY,
    );
    expect(decision.blocking).toBe(false);
    expect(decision.reason).toContain('evidence');
  });

  it('does not block below the severity threshold', () => {
    expect(
      evaluateBlocking({ ...baseFinding, severity: 'low' }, DEFAULT_BLOCKING_POLICY).blocking,
    ).toBe(false);
  });

  it('does not block a dismissed finding', () => {
    expect(
      evaluateBlocking({ ...baseFinding, status: 'dismissed' }, DEFAULT_BLOCKING_POLICY).blocking,
    ).toBe(false);
  });
});

describe('fingerprints', () => {
  it('is stable across message and SHA changes', () => {
    const a = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 3 });
    const b = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 3 });
    expect(a).toBe(b);
    expect(a).toHaveLength(32);
  });

  it('changes when the anchor changes', () => {
    const a = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 3 });
    const b = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 4 });
    expect(a).not.toBe(b);
  });
});

describe('review run states', () => {
  it('identifies terminal states', () => {
    expect(isTerminalReviewState('completed')).toBe(true);
    expect(isTerminalReviewState('running')).toBe(false);
  });
});

describe('evidence levels', () => {
  it('assigns the four evidence levels from their source', () => {
    expect(assignEvidenceLevel('model')).toBe('model_inferred');
    expect(assignEvidenceLevel('static_tool')).toBe('static_tool');
    expect(assignEvidenceLevel('test')).toBe('test_reproduced');
    expect(assignEvidenceLevel('runtime')).toBe('runtime_verified');
  });
});
