import { describe, expect, it } from 'vitest';
import { computeAgentDecision, deriveWorkflowState, type Finding } from '../src/index.js';

const headSha = 'a'.repeat(40);

const baseFinding: Finding = {
  id: 'f1',
  fingerprint: 'fp1',
  agentId: 'dataguard',
  title: 'Unsafe migration',
  body: 'Dropping a column without a backfill loses data.',
  severity: 'blocker',
  evidenceLevel: 'static_tool',
  confidence: 0.95,
  file: 'db/migrations/0002.sql',
  line: 12,
  status: 'open',
  headSha,
};

const clean = computeAgentDecision({ findings: [] });
const withNotes = computeAgentDecision({
  findings: [{ ...baseFinding, evidenceLevel: 'model_inferred' }],
});
const blocking = computeAgentDecision({ findings: [baseFinding] });
const disputed = computeAgentDecision({
  findings: [],
  votes: [{ agentId: 'verifier', findingId: 'f1', vote: 'disagree' }],
});
const incomplete = computeAgentDecision({
  findings: [],
  mandatoryTools: [{ tool: 'tests', status: 'missing' }],
});
const failed = computeAgentDecision({
  findings: [],
  mandatoryTools: [{ tool: 'typecheck', status: 'failed' }],
});

describe('workflow states', () => {
  it('derives approved for a clean non-blocking decision', () => {
    const result = deriveWorkflowState({ decision: clean });
    expect(result.state).toBe('approved');
    expect(result.blocking).toBe(false);
    expect(result.requiresHuman).toBe(false);
  });

  it('derives approved_with_notes when only advisory findings exist', () => {
    const result = deriveWorkflowState({ decision: withNotes });
    expect(result.state).toBe('approved_with_notes');
    expect(result.blocking).toBe(false);
  });

  it('derives changes_requested when a blocking finding exists', () => {
    const result = deriveWorkflowState({ decision: blocking });
    expect(result.state).toBe('changes_requested');
    expect(result.blocking).toBe(true);
    expect(result.requiresHuman).toBe(false);
  });

  it('derives disputed when model votes disagree without a blocking finding', () => {
    const result = deriveWorkflowState({ decision: disputed });
    expect(result.state).toBe('disputed');
    expect(result.blocking).toBe(true);
    expect(result.requiresHuman).toBe(true);
  });

  it('derives human_review when a human review is requested', () => {
    const result = deriveWorkflowState({ decision: clean, humanReviewRequested: true });
    expect(result.state).toBe('human_review');
    expect(result.blocking).toBe(true);
    expect(result.requiresHuman).toBe(true);
  });

  it('derives incomplete for a missing required tool', () => {
    const result = deriveWorkflowState({ decision: incomplete });
    expect(result.state).toBe('incomplete');
    expect(result.blocking).toBe(true);
    expect(result.requiresHuman).toBe(true);
  });

  it('derives failed for a failed required tool', () => {
    const result = deriveWorkflowState({ decision: failed });
    expect(result.state).toBe('failed');
    expect(result.blocking).toBe(true);
    expect(result.requiresHuman).toBe(false);
  });

  it('requires mandatory specialist results', () => {
    expect(
      deriveWorkflowState({
        decision: clean,
        specialists: [{ agentId: 'security', status: 'missing' }],
      }).state,
    ).toBe('incomplete');
    expect(
      deriveWorkflowState({
        decision: clean,
        specialists: [{ agentId: 'security', status: 'failed' }],
      }).state,
    ).toBe('failed');
    expect(
      deriveWorkflowState({
        decision: clean,
        specialists: [{ agentId: 'security', required: false, status: 'missing' }],
      }).state,
    ).toBe('approved');
  });

  it('is deterministic across specialist input order', () => {
    const forward = deriveWorkflowState({
      decision: clean,
      specialists: [
        { agentId: 'security', status: 'completed' },
        { agentId: 'performance', status: 'missing' },
      ],
    });
    const reversed = deriveWorkflowState({
      decision: clean,
      specialists: [
        { agentId: 'performance', status: 'missing' },
        { agentId: 'security', status: 'completed' },
      ],
    });
    expect(forward).toEqual(reversed);
  });
});
