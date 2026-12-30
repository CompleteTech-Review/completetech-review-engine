import { describe, expect, it } from 'vitest';
import type { FusionRun } from '../src/fusion-quality-comparison.js';
import {
  comparePairedFusionAgentDifferences,
  type FusionAgentDifference,
} from '../src/fusion-agent-differences.js';
import type { PairedFusionFixture } from '../src/paired-fusion-inputs.js';

const makeFixture = (
  run: FusionRun,
  order = run.cases.map(({ caseId }) => caseId),
): PairedFusionFixture => ({
  corpusRevision: 'corpus-r1',
  run,
  caseInputs: order.map((caseId) => ({ caseId, inputDigest: `digest-${caseId}` })),
});

const getRows = (rows: FusionAgentDifference[] | null) =>
  Object.fromEntries(rows?.map((row) => [row.agentId, row]) ?? []);

describe('paired fusion agent differences', () => {
  it('reports clean participating agents with zero findings and counts paired cases', () => {
    const run: FusionRun = {
      cases: [
        { caseId: 'clean', agents: ['alpha', 'beta'], completed: true, findings: [] },
        { caseId: 'also-clean', agents: ['alpha'], completed: true, findings: [] },
      ],
    };
    const result = comparePairedFusionAgentDifferences(makeFixture(run), makeFixture(run), 0);
    expect(result.comparison).toMatchObject({ status: 'complete', passed: true });
    expect(getRows(result.agentDifferences)).toEqual({
      alpha: {
        agentId: 'alpha',
        completePairedCaseCount: 2,
        dedicatedFindings: 0,
        fusedFindings: 0,
        losses: 0,
        extras: 0,
        transfersOut: 0,
        transfersIn: 0,
      },
      beta: {
        agentId: 'beta',
        completePairedCaseCount: 1,
        dedicatedFindings: 0,
        fusedFindings: 0,
        losses: 0,
        extras: 0,
        transfersOut: 0,
        transfersIn: 0,
      },
    });
  });

  it('exposes exchanged ownership even when per-case and total finding counts match', () => {
    const dedicated: FusionRun = {
      cases: [
        {
          caseId: 'one',
          agents: ['alpha', 'beta'],
          completed: true,
          findings: [
            { findingId: 'a', agentId: 'alpha' },
            { findingId: 'b', agentId: 'beta' },
          ],
        },
      ],
    };
    const fused: FusionRun = {
      cases: [
        {
          caseId: 'one',
          agents: ['alpha', 'beta'],
          completed: true,
          findings: [
            { findingId: 'a', agentId: 'beta' },
            { findingId: 'b', agentId: 'alpha' },
          ],
        },
      ],
    };
    const result = comparePairedFusionAgentDifferences(
      makeFixture(dedicated),
      makeFixture(fused),
      8,
    );
    expect(result.comparison).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: true,
    });
    expect(getRows(result.agentDifferences)).toMatchObject({
      alpha: { dedicatedFindings: 1, fusedFindings: 1, transfersOut: 1, transfersIn: 1 },
      beta: { dedicatedFindings: 1, fusedFindings: 1, transfersOut: 1, transfersIn: 1 },
    });
  });

  it('keys repeated finding IDs by case and attributes losses, extras, and transfers', () => {
    const dedicated: FusionRun = {
      cases: [
        {
          caseId: 'one',
          agents: ['alpha', 'beta'],
          completed: true,
          findings: [
            { findingId: 'same', agentId: 'alpha' },
            { findingId: 'gone', agentId: 'beta' },
          ],
        },
        {
          caseId: 'two',
          agents: ['alpha', 'beta'],
          completed: true,
          findings: [{ findingId: 'same', agentId: 'beta' }],
        },
      ],
    };
    const fused: FusionRun = {
      cases: [
        {
          caseId: 'two',
          agents: ['beta', 'alpha'],
          completed: true,
          findings: [
            { findingId: 'same', agentId: 'alpha' },
            { findingId: 'new', agentId: 'beta' },
          ],
        },
        {
          caseId: 'one',
          agents: ['beta', 'alpha'],
          completed: true,
          findings: [{ findingId: 'same', agentId: 'beta' }],
        },
      ],
    };
    const result = comparePairedFusionAgentDifferences(
      makeFixture(dedicated),
      makeFixture(fused),
      2,
    );
    const rows = getRows(result.agentDifferences) as Record<string, FusionAgentDifference>;
    expect(result.comparison).toMatchObject({ status: 'complete', passed: false });
    expect(rows.alpha).toMatchObject({
      completePairedCaseCount: 2,
      dedicatedFindings: 1,
      fusedFindings: 1,
      losses: 0,
      extras: 0,
      transfersOut: 1,
      transfersIn: 1,
    });
    expect(rows.beta).toMatchObject({
      completePairedCaseCount: 2,
      dedicatedFindings: 2,
      fusedFindings: 2,
      losses: 1,
      extras: 1,
      transfersOut: 1,
      transfersIn: 1,
    });
    expect(
      rows.alpha!.dedicatedFindings -
        rows.alpha!.losses -
        rows.alpha!.transfersOut +
        rows.alpha!.transfersIn +
        rows.alpha!.extras,
    ).toBe(rows.alpha!.fusedFindings);
    expect(
      rows.beta!.dedicatedFindings -
        rows.beta!.losses -
        rows.beta!.transfersOut +
        rows.beta!.transfersIn +
        rows.beta!.extras,
    ).toBe(rows.beta!.fusedFindings);
  });

  it('does not return difference rows for unavailable or incomplete comparisons', () => {
    const complete: FusionRun = {
      cases: [{ caseId: 'one', agents: ['alpha'], completed: true, findings: [] }],
    };
    const incomplete: FusionRun = {
      cases: [{ caseId: 'one', agents: ['alpha'], completed: false, findings: [] }],
    };
    const incompleteResult = comparePairedFusionAgentDifferences(
      makeFixture(incomplete),
      makeFixture(incomplete),
      0,
    );
    expect(incompleteResult).toEqual({
      comparison: expect.objectContaining({ status: 'incomplete', lost: null, extra: null }),
      agentDifferences: null,
    });
    const changed = makeFixture(complete);
    changed.caseInputs[0]!.inputDigest = 'changed';
    expect(comparePairedFusionAgentDifferences(makeFixture(complete), changed, 0)).toEqual({
      comparison: { status: 'unavailable', reason: 'input-mismatch' },
      agentDifferences: null,
    });
  });

  it('preserves caller tolerance and verdict, independent of case and input order', () => {
    const dedicated: FusionRun = {
      cases: [
        {
          caseId: 'one',
          agents: ['alpha'],
          completed: true,
          findings: [{ findingId: 'x', agentId: 'alpha' }],
        },
        { caseId: 'two', agents: ['alpha'], completed: true, findings: [] },
      ],
    };
    const fused: FusionRun = {
      cases: [
        { caseId: 'two', agents: ['alpha'], completed: true, findings: [] },
        { caseId: 'one', agents: ['alpha'], completed: true, findings: [] },
      ],
    };
    const left = comparePairedFusionAgentDifferences(makeFixture(dedicated), makeFixture(fused), 0);
    const right = comparePairedFusionAgentDifferences(
      makeFixture({ cases: [...dedicated.cases].reverse() }, ['two', 'one']),
      makeFixture({ cases: [...fused.cases].reverse() }, ['one', 'two']),
      1,
    );
    expect(left.comparison).toMatchObject({
      status: 'complete',
      passed: false,
      withinTolerance: false,
    });
    expect(right.comparison).toMatchObject({
      status: 'complete',
      passed: true,
      withinTolerance: true,
    });
    expect(getRows(left.agentDifferences).alpha).toMatchObject({ losses: 1, extras: 0 });
    expect(getRows(right.agentDifferences).alpha).toMatchObject({ losses: 1, extras: 0 });
  });
});
