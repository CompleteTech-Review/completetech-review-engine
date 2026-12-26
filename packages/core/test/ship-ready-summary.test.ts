import { describe, expect, it } from 'vitest';
import { computeAgentDecision } from '../src/decision.js';
import { deriveWorkflowState } from '../src/workflow-state.js';
import { createShipReadySummary, ShipReadySummarySchema } from '../src/ship-ready-summary.js';

describe('ShipReady summary', () => {
  it('reports all blockers and incomplete work even when policy precedence selects one reason', () => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [
        { tool: 'ci', status: 'missing' },
        { tool: 'lint', status: 'failed' },
      ],
    });
    const workflow = deriveWorkflowState({
      decision,
      requiredSpecialists: ['security'],
      specialists: [
        { agentId: 'quality', required: false, status: 'completed' },
        { agentId: 'design', required: false, status: 'skipped' },
      ],
    });
    const before = structuredClone({ decision, workflow });
    const summary = createShipReadySummary({ decision, workflow });
    expect(ShipReadySummarySchema.parse(summary)).toEqual(summary);
    expect(summary.state).toBe(workflow.state);
    expect(summary.blocking).toBe(workflow.blocking);
    expect(summary.narrative).toContain('incomplete');
    expect(summary.coverage.map((item) => [item.specialist, item.status, item.required])).toEqual([
      ['design', 'skipped', false],
      ['quality', 'completed', false],
      ['security', 'missing', true],
    ]);
    expect(summary.incomplete).toEqual(
      expect.arrayContaining([
        expect.stringContaining('security'),
        expect.stringContaining('ci'),
        expect.stringContaining('lint'),
        expect.stringContaining('design'),
      ]),
    );
    expect(summary.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining('security'),
        expect.stringContaining('ci'),
        expect.stringContaining('lint'),
      ]),
    );
    expect({ decision, workflow }).toEqual(before);
  });

  it('keeps an approved decision and reports no invented work', () => {
    const decision = computeAgentDecision({ findings: [] });
    const workflow = deriveWorkflowState({ decision });
    const summary = createShipReadySummary({ decision, workflow });
    expect(summary.state).toBe('approved');
    expect(summary.blocking).toBe(false);
    expect(summary.blockers).toEqual([]);
    expect(summary.incomplete).toEqual([]);
    expect(summary.coverage).toEqual([]);
  });

  it('retains a blocking finding and budget exhaustion despite specialist precedence', () => {
    const decision = computeAgentDecision({
      findings: [
        {
          id: 'risk',
          fingerprint: 'fp',
          agentId: 'security',
          title: 'Risk',
          body: 'Evidence',
          severity: 'blocker',
          evidenceLevel: 'static_tool',
          confidence: 0.9,
          file: 'src/a.ts',
          line: 1,
          status: 'open',
          headSha: 'a'.repeat(40),
        },
      ],
      budget: { exhausted: true, reasons: ['run_cap'] },
    });
    const workflow = deriveWorkflowState({ decision, requiredSpecialists: ['security'] });
    const summary = createShipReadySummary({ decision, workflow });
    expect(summary.state).toBe('incomplete');
    expect(summary.blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining('risk'),
        expect.stringContaining('Budget exhausted'),
      ]),
    );
    expect(summary.incomplete).toEqual(
      expect.arrayContaining([expect.stringContaining('Budget exhausted')]),
    );
  });

  it('sanitizes untrusted text in all fields and rejects invalid input', () => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: '<img src=x> @person', status: 'failed' }],
    });
    const workflow = deriveWorkflowState({
      decision,
      specialists: [{ agentId: '<script> @person', status: 'missing' }],
    });
    const output = JSON.stringify(createShipReadySummary({ decision, workflow }));
    expect(output).not.toContain('<script>');
    expect(output).not.toContain('<img');
    expect(output).not.toContain('@person');
    expect(() =>
      createShipReadySummary({ decision, workflow: { ...workflow, state: 'unknown' } }),
    ).toThrow();
  });
});
