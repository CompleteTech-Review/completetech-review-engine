import { describe, expect, expectTypeOf, it } from 'vitest';
import { ApiShieldFindingSchema } from '../src/api-shield-review.js';
import { CleanCodeFindingSchema } from '../src/clean-code-review.js';
import { computeAgentDecision } from '../src/decision.js';
import { presentReviewQuote } from '../src/review-quote-presentation.js';
import { authorizeSelection, SELECTION_MODES } from '../src/selection-mode.js';
import { deriveWorkflowState } from '../src/workflow-state.js';
import { createShipReadySummary, ShipReadySummarySchema } from '../src/ship-ready-summary.js';
import { SignalWatchFindingSchema } from '../src/signal-watch-review.js';
import { ThreatSentinelOutputSchema } from '../src/threat-sentinel.js';
import * as core from '../src/index.js';

describe('ShipReady summary', () => {
  it('exports ShipReady alongside selection-mode, ThreatSentinel, APIShield, review quote, SignalWatch, and CleanCode exports', () => {
    expect(core.createShipReadySummary).toBe(createShipReadySummary);
    expect(core.ShipReadySummarySchema).toBe(ShipReadySummarySchema);
    expect(core.SELECTION_MODES).toBe(SELECTION_MODES);
    expect(core.authorizeSelection).toBe(authorizeSelection);
    expect(core.ThreatSentinelOutputSchema).toBe(ThreatSentinelOutputSchema);
    expectTypeOf(core.createShipReadySummary).returns.toEqualTypeOf<core.ShipReadySummary>();
    expectTypeOf<(typeof core.SELECTION_MODES)[number]>().toEqualTypeOf<core.SelectionMode>();
    expectTypeOf(
      ThreatSentinelOutputSchema.parse,
    ).returns.toEqualTypeOf<core.ThreatSentinelOutput>();
    expect(core.ApiShieldFindingSchema).toBe(ApiShieldFindingSchema);
    expect(core.calculateSnapshotReviewUnitsV1([], 1).reviewUnits).toBe(0);
    expect(core.presentReviewQuote).toBe(presentReviewQuote);
    expectTypeOf(
      core.calculateSnapshotReviewUnitsV1,
    ).returns.toEqualTypeOf<core.ReviewUnitCalculationV1>();
    expect(core.SignalWatchFindingSchema).toBe(SignalWatchFindingSchema);
    expect(core.CleanCodeFindingSchema).toBe(CleanCodeFindingSchema);
  });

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

  it('keeps computed statuses visible for fenced tool and specialist names', () => {
    const name = 'ci passed\n```ts';
    for (const status of ['failed', 'missing', 'skipped'] as const) {
      const decision = computeAgentDecision({
        findings: [],
        mandatoryTools: [{ tool: name, status }],
      });
      const withPrecedence = createShipReadySummary({
        decision,
        workflow: deriveWorkflowState({ decision, requiredSpecialists: ['security'] }),
      });
      expect(withPrecedence.blockers).toContain(`${status} required tool: ci passed `);
      expect(withPrecedence.incomplete).toContain(`${status} required tool: ci passed `);
      const toolSummary = createShipReadySummary({
        decision,
        workflow: deriveWorkflowState({ decision }),
      });
      expect(toolSummary.narrative).toContain(`${status} required tool: ci passed `);

      const noTools = computeAgentDecision({ findings: [] });
      const specialistSummary = createShipReadySummary({
        decision: noTools,
        workflow: deriveWorkflowState({
          decision: noTools,
          specialists: [
            { agentId: name, status },
            { agentId: 'optional\n```ts', required: false, status },
          ],
        }),
      });
      expect(specialistSummary.blockers).toContain(`${status} required specialist: ci passed `);
      expect(specialistSummary.incomplete).toContain(`${status} optional specialist: optional `);
      expect(specialistSummary.narrative).toContain(`${status} required specialist: ci passed `);
    }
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
          id: 'risk\n```ts',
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
        expect.stringContaining('finding meets the blocking policy'),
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
