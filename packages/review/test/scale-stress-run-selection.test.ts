import { describe, expect, it } from 'vitest';
import { assessScaleArchitectStressRunSelection as assess } from '../src/scale-stress-run-selection.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
  assertion: {
    scenarioId: 'checkout-burst',
    metricId: 'http_req_duration',
    thresholdId: 'p95-limit',
  },
};
const selection = {
  runId: 'run-selected',
  findingId: finding.id,
  headSha: scope.headSha,
  assertion: finding.assertion,
};
const observation = (runId = selection.runId, extra: Record<string, unknown> = {}) => ({
  ...scope,
  runId,
  findingId: finding.id,
  scenarioId: finding.assertion.scenarioId,
  metricId: finding.assertion.metricId,
  thresholdId: finding.assertion.thresholdId,
  executionVerified: true,
  outcomeVerified: true,
  runStatus: 'completed',
  thresholdOutcome: 'failed',
  evidenceRef: `${runId}-opaque`,
  ...extra,
});
const run = (
  observations: unknown[],
  options: {
    complete?: boolean;
    selected?: typeof selection;
    selectedFinding?: typeof finding;
  } = {},
) =>
  assess({
    scope,
    finding: options.selectedFinding ?? finding,
    selection: options.selected ?? selection,
    observations,
    complete: options.complete ?? true,
  });

describe('ScaleArchitect stress run selection', () => {
  it('uses only the explicitly selected run, even when a superseded run failed', () => {
    const result = run([
      observation('run-superseded'),
      observation(selection.runId, { thresholdOutcome: 'passed' }),
    ]);
    expect(result).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('does not borrow verification from another run when the selected run aborted', () => {
    const result = run([
      observation('run-other'),
      observation(selection.runId, { runStatus: 'aborted', executionVerified: false }),
    ]);
    expect(result).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('promotes a verified failed threshold from the selected run only', () => {
    expect(run([observation('run-other'), observation()])).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['run-selected-opaque'],
      card: 'Matching CI evidence supports this finding.',
      summary: 'Matching CI evidence supports this finding.',
    });
  });

  it('reports a missing selected attempt with complete and incomplete discovery semantics', () => {
    const complete = run([observation('run-other')]);
    expect(complete).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'No CI evidence is available for this review.',
      summary: 'No CI evidence is available for this review.',
    });
    const incomplete = run([observation('run-other')], { complete: false });
    expect(incomplete.card).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );
    expect(incomplete.summary).toBe(incomplete.card);
  });

  it('keeps conflicting final outcomes in the selected run inconclusive', () => {
    const result = run([
      observation(),
      observation(selection.runId, { thresholdOutcome: 'passed' }),
    ]);
    expect(result).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence is available, but none reproduces this finding.',
      summary: 'CI evidence is available, but none reproduces this finding.',
    });
  });

  it('rejects a selection scoped to a different finding, head or assertion', () => {
    expect(() => run([], { selected: { ...selection, findingId: 'other-finding' } })).toThrow(
      'selection scope mismatch',
    );
    expect(() => run([], { selected: { ...selection, headSha: 'b'.repeat(40) } })).toThrow(
      'selection scope mismatch',
    );
    expect(() =>
      run([], {
        selected: {
          ...selection,
          assertion: { ...finding.assertion, thresholdId: 'other-threshold' },
        },
      }),
    ).toThrow('selection scope mismatch');
  });

  it('does not promote stale observation scope', () => {
    expect(run([observation(selection.runId, { headSha: 'b'.repeat(40) })])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
  });

  it('describes empty complete and incomplete discovery identically in card and summary', () => {
    const complete = run([]);
    expect(complete).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'No CI evidence is available for this review.',
      summary: 'No CI evidence is available for this review.',
    });
    const incomplete = run([], { complete: false });
    expect(incomplete).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: 'CI evidence availability is unknown. The snapshot is incomplete.',
      summary: 'CI evidence availability is unknown. The snapshot is incomplete.',
    });
  });
});
