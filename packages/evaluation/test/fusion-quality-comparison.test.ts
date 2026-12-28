import { describe, expect, it } from 'vitest';
import { compareFusionQuality, type FusionRun } from '../src/fusion-quality-comparison.js';

const run = (): FusionRun => ({
  cases: [
    {
      caseId: 'one',
      agents: ['alpha', 'beta'],
      completed: true,
      findings: [
        { findingId: 'x', agentId: 'alpha' },
        { findingId: 'y', agentId: 'beta' },
      ],
    },
    { caseId: 'clean', agents: ['alpha'], completed: true, findings: [] },
  ],
});

describe('paired fusion quality comparison', () => {
  it('accepts exact parity regardless of order, including a completed clean case', () => {
    const dedicated = run();
    const fused = run();
    fused.cases.reverse();
    fused.cases[1]!.agents.reverse();
    fused.cases[1]!.findings.reverse();
    expect(compareFusionQuality(dedicated, fused, 0)).toMatchObject({
      status: 'complete',
      passed: true,
      withinTolerance: true,
      ownershipMatches: true,
      lost: [],
      extra: [],
      reassigned: [],
    });
  });
  it('applies the inclusive count tolerance to lost and extra findings', () => {
    const fused = run();
    fused.cases[0]!.findings = [
      { findingId: 'z', agentId: 'alpha' },
      { findingId: 'y', agentId: 'beta' },
    ];
    expect(compareFusionQuality(run(), fused, 1)).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: false,
    });
    expect(compareFusionQuality(run(), fused, 2)).toMatchObject({
      passed: true,
      withinTolerance: true,
      ownershipMatches: true,
      lost: [{ caseId: 'one', findingId: 'x', agentId: 'alpha' }],
      extra: [{ caseId: 'one', findingId: 'z', agentId: 'alpha' }],
    });
  });
  it('fails ownership on reassignment even when global totals and tolerance match', () => {
    const fused = run();
    fused.cases[0]!.findings[0]!.agentId = 'beta';
    expect(compareFusionQuality(run(), fused, 10)).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: true,
      ownershipMatches: false,
      lost: [],
      extra: [],
      reassigned: [
        { caseId: 'one', findingId: 'x', dedicatedAgentId: 'alpha', fusedAgentId: 'beta' },
      ],
    });
  });
  it('does not compare missing cases, membership, or unfinished executions', () => {
    const missing = run();
    missing.cases.pop();
    const members = run();
    members.cases[0]!.agents.pop();
    members.cases[0]!.findings.pop();
    const unfinished = run();
    unfinished.cases[0]!.completed = false;
    unfinished.cases[0]!.findings = [];
    for (const fused of [missing, members, unfinished, { cases: [] }]) {
      expect(compareFusionQuality(run(), fused, 10)).toMatchObject({
        status: 'incomplete',
        passed: false,
        withinTolerance: null,
        ownershipMatches: null,
      });
    }
    expect(compareFusionQuality({ cases: [] }, { cases: [] }, 0).status).toBe('incomplete');
  });
  it('rejects invalid tolerance, duplicate identities and unlisted owners', () => {
    for (const value of [-1, 0.5, NaN, Infinity])
      expect(() => compareFusionQuality(run(), run(), value)).toThrow();
    const duplicateCase = run();
    duplicateCase.cases.push(duplicateCase.cases[0]!);
    const duplicateAgent = run();
    duplicateAgent.cases[0]!.agents.push('alpha');
    const duplicateFinding = run();
    duplicateFinding.cases[0]!.findings.push({ findingId: 'x', agentId: 'beta' });
    const unknownOwner = run();
    unknownOwner.cases[0]!.findings[0]!.agentId = 'other';
    for (const input of [duplicateCase, duplicateAgent, duplicateFinding, unknownOwner])
      expect(() => compareFusionQuality(run(), input, 0)).toThrow();
  });
});
