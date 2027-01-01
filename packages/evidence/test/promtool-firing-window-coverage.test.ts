import { describe, expect, it } from 'vitest';
import {
  PROMTOOL_FIRING_WINDOW_COVERAGE_VERSION,
  assessPromtoolFiringWindowCoverage,
  type PromtoolAlertTimingEvidence,
  type PromtoolFiringWindowCoverageInput,
} from '../src/promtool-firing-window-coverage.js';

const headSha = 'a'.repeat(40);
const otherSha = 'b'.repeat(40);

function baseInput(): PromtoolFiringWindowCoverageInput {
  return {
    ruleEvidence: {
      headSha,
      inventory: { headSha, complete: true, paths: ['rules/api.yml'] },
      invocation: {
        headSha,
        status: 'executed',
        toolVersion: '2.54.0',
        files: [
          {
            path: 'rules/api.yml',
            diagnostics: [{ rule: 'AnnotationCheck', message: 'synthetic warning' }],
          },
        ],
      },
    },
    changed: {
      status: 'complete',
      revision: headSha,
      rules: [
        {
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          labels: { severity: 'page' },
        },
      ],
    },
    observations: {
      status: 'available',
      revision: headSha,
      ruleFiles: ['rules/api.yml'],
      cases: [
        {
          id: 'case-early',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
        {
          id: 'case-late',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
        {
          id: 'case-no-alert',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'no_alert',
        },
      ],
    },
    timing: {
      status: 'available',
      revision: headSha,
      rules: [
        {
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          previousHoldMs: 5_000,
          currentHoldMs: 10_000,
        },
      ],
      cases: [
        {
          id: 'case-early',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'firing',
          activeFromMs: 0,
          evaluationIntervalMs: 5_000,
          expectedAtMs: 5_000,
        },
        {
          id: 'case-late',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'firing',
          activeFromMs: 0,
          evaluationIntervalMs: 5_000,
          expectedAtMs: 15_000,
        },
      ],
    },
  };
}

describe('promtool firing window coverage', () => {
  it('reports when a longer hold invalidates one of two passing firing cases while preserving tool results', () => {
    const result = assessPromtoolFiringWindowCoverage(baseInput());

    expect(result.validatorVersion).toBe(PROMTOOL_FIRING_WINDOW_COVERAGE_VERSION);
    expect(result.revision).toBe(headSha);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.status).toBe('complete');
    expect(result.ruleTestJoinStatus).toBe('complete');
    expect(result.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(result.ruleFiles).toEqual([
      {
        path: 'rules/api.yml',
        status: 'checked',
        diagnostics: [{ rule: 'AnnotationCheck', message: 'synthetic warning' }],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.alerts).toEqual([
      {
        file: 'rules/api.yml',
        group: 'api',
        alert: 'HighLatency',
        diagnosticFile: 'rules/api.yml',
        ruleFileChecked: true,
        ruleFileStatus: 'checked',
        passingFiring: ['case-early', 'case-late'],
        passingNoAlert: ['case-no-alert'],
        failed: [],
        labelMismatches: [],
        testStatus: 'covered',
        timingStatus: 'complete',
        firingWindowStatus: 'partially_too_early',
        allPassingFiringTooEarly: false,
        feasiblePassingFiring: ['case-late'],
        unreachablePassingFiring: ['case-early'],
        unknownPassingFiring: [],
      },
    ]);
  });

  it('identifies loss of the last feasible passing firing case while keeping original tool results visible', () => {
    const input = baseInput();
    const result = assessPromtoolFiringWindowCoverage({
      ...input,
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            previousHoldMs: 5_000,
            currentHoldMs: 20_000,
          },
        ],
        cases: input.timing.status === 'available' ? input.timing.cases : [],
      },
    });

    expect(result.status).toBe('complete');
    expect(result.ruleTestJoinStatus).toBe('complete');
    expect(result.alertsWithAllPassingFiringTooEarly).toEqual([
      { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
    ]);
    expect(result.alerts[0]).toMatchObject({
      ruleFileChecked: true,
      ruleFileStatus: 'checked',
      testStatus: 'covered',
      passingFiring: ['case-early', 'case-late'],
      passingNoAlert: ['case-no-alert'],
      timingStatus: 'complete',
      firingWindowStatus: 'all_too_early',
      allPassingFiringTooEarly: true,
      feasiblePassingFiring: [],
      unreachablePassingFiring: ['case-early', 'case-late'],
      unknownPassingFiring: [],
    });
    expect(result.ruleFiles[0]?.diagnostics).toEqual([
      { rule: 'AnnotationCheck', message: 'synthetic warning' },
    ]);
  });

  it('treats exact hold boundaries according to comparePrometheusAlertTestTiming', () => {
    const base = baseInput();
    const singleObservation = {
      status: 'available' as const,
      revision: headSha,
      ruleFiles: ['rules/api.yml'],
      cases: [
        {
          id: 'case-boundary',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed' as const,
          expectation: 'firing' as const,
          expectedLabels: { severity: 'page' },
        },
      ],
    };

    // Expectation at exact new eligible tick (ceil(6000 / 5000) * 5000 = 10000) remains feasible.
    const atNewBoundary = assessPromtoolFiringWindowCoverage({
      ...base,
      observations: singleObservation,
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            previousHoldMs: 4_000,
            currentHoldMs: 6_000,
          },
        ],
        cases: [
          {
            id: 'case-boundary',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 10_000,
          },
        ],
      },
    });
    expect(atNewBoundary.status).toBe('complete');
    expect(atNewBoundary.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(atNewBoundary.alerts[0]).toMatchObject({
      testStatus: 'covered',
      passingFiring: ['case-boundary'],
      timingStatus: 'complete',
      firingWindowStatus: 'feasible',
      allPassingFiringTooEarly: false,
      feasiblePassingFiring: ['case-boundary'],
      unreachablePassingFiring: [],
      unknownPassingFiring: [],
    });

    // Expectation at exact old eligible tick (5000 < 10000) loses its only feasible case.
    const atOldBoundary = assessPromtoolFiringWindowCoverage({
      ...base,
      observations: singleObservation,
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            previousHoldMs: 4_000,
            currentHoldMs: 6_000,
          },
        ],
        cases: [
          {
            id: 'case-boundary',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
        ],
      },
    });
    expect(atOldBoundary.status).toBe('complete');
    expect(atOldBoundary.alertsWithAllPassingFiringTooEarly).toEqual([
      { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
    ]);
    expect(atOldBoundary.alerts[0]).toMatchObject({
      testStatus: 'covered',
      passingFiring: ['case-boundary'],
      timingStatus: 'complete',
      firingWindowStatus: 'all_too_early',
      allPassingFiringTooEarly: true,
      feasiblePassingFiring: [],
      unreachablePassingFiring: ['case-boundary'],
      unknownPassingFiring: [],
    });
  });

  it('keeps unaligned evaluations and missing timestamps unknown', () => {
    const base = baseInput();

    // Case 1: unaligned expectedAtMs on the second case alongside a too-early first case.
    const unaligned = assessPromtoolFiringWindowCoverage({
      ...base,
      timing: {
        status: 'available',
        revision: headSha,
        rules: base.timing.status === 'available' ? base.timing.rules : [],
        cases: [
          {
            id: 'case-early',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'case-late',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 6_000,
          },
        ],
      },
    });
    expect(unaligned.status).toBe('incomplete');
    expect(unaligned.ruleTestJoinStatus).toBe('complete');
    expect(unaligned.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(unaligned.alerts[0]).toMatchObject({
      testStatus: 'covered',
      passingFiring: ['case-early', 'case-late'],
      timingStatus: 'inconclusive',
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      feasiblePassingFiring: [],
      unreachablePassingFiring: ['case-early'],
      unknownPassingFiring: ['case-late'],
    });

    // Case 2: missing timestamps on case-late.
    const missingTimestamp = assessPromtoolFiringWindowCoverage({
      ...base,
      timing: {
        status: 'available',
        revision: headSha,
        rules: base.timing.status === 'available' ? base.timing.rules : [],
        cases: [
          {
            id: 'case-early',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'case-late',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            evaluationIntervalMs: 5_000,
            expectedAtMs: 15_000,
          },
        ],
      },
    });
    expect(missingTimestamp.status).toBe('incomplete');
    expect(missingTimestamp.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(missingTimestamp.alerts[0]).toMatchObject({
      timingStatus: 'inconclusive',
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      unreachablePassingFiring: ['case-early'],
      unknownPassingFiring: ['case-late'],
    });

    // Case 3: negative elapsed time (expectedAtMs < activeFromMs) remains unknown.
    const negativeElapsed = assessPromtoolFiringWindowCoverage({
      ...base,
      timing: {
        status: 'available',
        revision: headSha,
        rules: base.timing.status === 'available' ? base.timing.rules : [],
        cases: [
          {
            id: 'case-early',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 10_000,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'case-late',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 15_000,
          },
        ],
      },
    });
    expect(negativeElapsed.status).toBe('incomplete');
    expect(negativeElapsed.alerts[0]).toMatchObject({
      timingStatus: 'inconclusive',
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      feasiblePassingFiring: ['case-late'],
      unknownPassingFiring: ['case-early'],
    });
  });

  it('disambiguates repeated alert names with full identity and keeps ambiguous matches unknown', () => {
    const repeatedBase: Omit<PromtoolFiringWindowCoverageInput, 'timing'> = {
      ruleEvidence: {
        headSha,
        inventory: { headSha, complete: true, paths: ['rules/api.yml', 'rules/worker.yml'] },
        invocation: {
          headSha,
          status: 'executed',
          toolVersion: '2.54.0',
          files: [
            { path: 'rules/api.yml', diagnostics: [] },
            { path: 'rules/worker.yml', diagnostics: [] },
          ],
        },
      },
      changed: {
        status: 'complete',
        revision: headSha,
        rules: [
          {
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            labels: { severity: 'page' },
          },
          {
            file: 'rules/worker.yml',
            group: 'worker',
            alert: 'HighLatency',
            labels: { severity: 'ticket' },
          },
        ],
      },
      observations: {
        status: 'available',
        revision: headSha,
        ruleFiles: ['rules/api.yml', 'rules/worker.yml'],
        cases: [
          {
            id: 'api-fire',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: { severity: 'page' },
          },
          {
            id: 'worker-fire',
            file: 'rules/worker.yml',
            group: 'worker',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: { severity: 'ticket' },
          },
        ],
      },
    };

    // Full (file, group, alert, case id) attributes each alert independently.
    const disambiguated = assessPromtoolFiringWindowCoverage({
      ...repeatedBase,
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
          {
            file: 'rules/worker.yml',
            group: 'worker',
            alert: 'HighLatency',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
        ],
        cases: [
          {
            id: 'api-fire',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'worker-fire',
            file: 'rules/worker.yml',
            group: 'worker',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 10_000,
          },
        ],
      },
    });
    expect(disambiguated.status).toBe('complete');
    expect(disambiguated.alertsWithAllPassingFiringTooEarly).toEqual([
      { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
    ]);
    expect(disambiguated.alerts[0]).toMatchObject({
      file: 'rules/api.yml',
      group: 'api',
      firingWindowStatus: 'all_too_early',
      allPassingFiringTooEarly: true,
      unreachablePassingFiring: ['api-fire'],
      feasiblePassingFiring: [],
    });
    expect(disambiguated.alerts[1]).toMatchObject({
      file: 'rules/worker.yml',
      group: 'worker',
      firingWindowStatus: 'feasible',
      allPassingFiringTooEarly: false,
      unreachablePassingFiring: [],
      feasiblePassingFiring: ['worker-fire'],
    });

    // Underspecified timing cases (omitting file/group) are ambiguous and remain unknown.
    const ambiguous = assessPromtoolFiringWindowCoverage({
      ...repeatedBase,
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
          {
            file: 'rules/worker.yml',
            group: 'worker',
            alert: 'HighLatency',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
        ],
        cases: [
          {
            id: 'api-fire',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'worker-fire',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 10_000,
          },
        ],
      },
    });
    expect(ambiguous.status).toBe('incomplete');
    expect(ambiguous.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(ambiguous.alerts[0]).toMatchObject({
      testStatus: 'covered',
      passingFiring: ['api-fire'],
      timingStatus: 'inconclusive',
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      unknownPassingFiring: ['api-fire'],
    });
    expect(ambiguous.alerts[1]).toMatchObject({
      testStatus: 'covered',
      passingFiring: ['worker-fire'],
      timingStatus: 'inconclusive',
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      unknownPassingFiring: ['worker-fire'],
    });

    // An extra underspecified case matching both rules keeps both alerts inconclusive/unknown.
    const extraAmbiguous = assessPromtoolFiringWindowCoverage({
      ...repeatedBase,
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
          {
            file: 'rules/worker.yml',
            group: 'worker',
            alert: 'HighLatency',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
        ],
        cases: [
          {
            id: 'api-fire',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'worker-fire',
            file: 'rules/worker.yml',
            group: 'worker',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 10_000,
          },
          {
            id: 'shared-unknown',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 10_000,
          },
        ],
      },
    });
    expect(extraAmbiguous.status).toBe('incomplete');
    expect(extraAmbiguous.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(extraAmbiguous.alerts.every((row) => row.firingWindowStatus === 'unknown')).toBe(true);
    expect(extraAmbiguous.alerts.every((row) => !row.allPassingFiringTooEarly)).toBe(true);
  });

  it('refuses to attribute timing evidence on revision mismatch while keeping original tool results visible', () => {
    const base = baseInput();

    // Mismatched timing revision keeps original promtool rule and test results visible.
    const timingMismatch = assessPromtoolFiringWindowCoverage({
      ...base,
      timing:
        base.timing.status === 'available' ? { ...base.timing, revision: otherSha } : base.timing,
    });
    expect(timingMismatch.status).toBe('revision-mismatch');
    expect(timingMismatch.ruleTestJoinStatus).toBe('complete');
    expect(timingMismatch.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(timingMismatch.ruleFiles[0]?.diagnostics).toHaveLength(1);
    expect(timingMismatch.alerts[0]).toMatchObject({
      ruleFileChecked: true,
      testStatus: 'covered',
      passingFiring: ['case-early', 'case-late'],
      passingNoAlert: ['case-no-alert'],
      timingStatus: 'unavailable',
      firingWindowStatus: 'unavailable',
      allPassingFiringTooEarly: false,
      feasiblePassingFiring: [],
      unreachablePassingFiring: [],
      unknownPassingFiring: ['case-early', 'case-late'],
    });

    // Mismatched observation revision marks both test and timing statuses unavailable.
    const observationMismatch = assessPromtoolFiringWindowCoverage({
      ...base,
      observations:
        base.observations.status === 'available'
          ? { ...base.observations, revision: otherSha }
          : base.observations,
    });
    expect(observationMismatch.status).toBe('revision-mismatch');
    expect(observationMismatch.ruleTestJoinStatus).toBe('revision-mismatch');
    expect(observationMismatch.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(observationMismatch.alerts[0]).toMatchObject({
      testStatus: 'unavailable',
      timingStatus: 'unavailable',
      firingWindowStatus: 'unavailable',
      allPassingFiringTooEarly: false,
    });
  });

  it('requires exact case identity and rejects mismatched timing metadata or missing records', () => {
    const base = baseInput();

    // Missing case-late from timing.cases keeps alert unknown even though case-early is too early.
    const missingCase = assessPromtoolFiringWindowCoverage({
      ...base,
      timing: {
        status: 'available',
        revision: headSha,
        rules: base.timing.status === 'available' ? base.timing.rules : [],
        cases: [
          {
            id: 'case-early',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
        ],
      },
    });
    expect(missingCase.status).toBe('incomplete');
    expect(missingCase.alerts[0]).toMatchObject({
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      unreachablePassingFiring: ['case-early'],
      unknownPassingFiring: ['case-late'],
    });

    // Contradictory timing case metadata (outcome: 'failed' or expectation: 'no_alert') stays unknown.
    const mismatchedPolarity = assessPromtoolFiringWindowCoverage({
      ...base,
      timing: {
        status: 'available',
        revision: headSha,
        rules: base.timing.status === 'available' ? base.timing.rules : [],
        cases: [
          {
            id: 'case-early',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'case-late',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'no_alert',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 15_000,
          },
        ],
      },
    });
    expect(mismatchedPolarity.status).toBe('incomplete');
    expect(mismatchedPolarity.alerts[0]).toMatchObject({
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      unreachablePassingFiring: ['case-early'],
      unknownPassingFiring: ['case-late'],
    });

    // Missing timing rule keeps alert unknown.
    const missingRule = assessPromtoolFiringWindowCoverage({
      ...base,
      timing: { status: 'available', revision: headSha, rules: [], cases: [] },
    });
    expect(missingRule.status).toBe('incomplete');
    expect(missingRule.alerts[0]).toMatchObject({
      timingStatus: 'missing',
      firingWindowStatus: 'unknown',
      allPassingFiringTooEarly: false,
      unknownPassingFiring: ['case-early', 'case-late'],
    });
  });

  it('ignores non-passing cases in timing attribution and preserves failed rule invocations', () => {
    const base = baseInput();

    // A label-mismatch case with a later feasible timestamp cannot rescue an alert whose
    // passing firing case is too early.
    const withLabelMismatch = assessPromtoolFiringWindowCoverage({
      ...base,
      ruleEvidence: {
        ...base.ruleEvidence,
        invocation: { headSha, status: 'failed', files: [] },
      },
      observations: {
        status: 'available',
        revision: headSha,
        ruleFiles: ['rules/api.yml'],
        cases: [
          {
            id: 'case-early',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: { severity: 'page' },
          },
          {
            id: 'case-wrong-label',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: { severity: 'ticket' },
          },
        ],
      },
      timing: {
        status: 'available',
        revision: headSha,
        rules: base.timing.status === 'available' ? base.timing.rules : [],
        cases: [
          {
            id: 'case-early',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'case-wrong-label',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 25_000,
          },
        ],
      },
    });
    expect(withLabelMismatch.status).toBe('incomplete');
    expect(withLabelMismatch.ruleTestJoinStatus).toBe('incomplete');
    expect(withLabelMismatch.alertsWithAllPassingFiringTooEarly).toEqual([
      { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
    ]);
    expect(withLabelMismatch.alerts[0]).toMatchObject({
      ruleFileChecked: false,
      ruleFileStatus: 'not-run',
      testStatus: 'covered',
      passingFiring: ['case-early'],
      labelMismatches: ['case-wrong-label'],
      firingWindowStatus: 'all_too_early',
      allPassingFiringTooEarly: true,
      feasiblePassingFiring: [],
      unreachablePassingFiring: ['case-early'],
    });

    // Negative-only alert has no passing firing cases to invalidate.
    const negativeOnly = assessPromtoolFiringWindowCoverage({
      ...base,
      observations: {
        status: 'available',
        revision: headSha,
        ruleFiles: ['rules/api.yml'],
        cases: [
          {
            id: 'case-no-alert',
            file: 'rules/api.yml',
            group: 'api',
            alert: 'HighLatency',
            outcome: 'passed',
            expectation: 'no_alert',
          },
        ],
      },
    });
    expect(negativeOnly.status).toBe('complete');
    expect(negativeOnly.alertsWithAllPassingFiringTooEarly).toEqual([]);
    expect(negativeOnly.alerts[0]).toMatchObject({
      testStatus: 'negative_only',
      passingNoAlert: ['case-no-alert'],
      firingWindowStatus: 'no_passing_firing',
      allPassingFiringTooEarly: false,
    });
  });

  it('handles unavailable snapshots, deterministic ordering, and input bounds', () => {
    const base = baseInput();

    const unavailableTiming = assessPromtoolFiringWindowCoverage({
      ...base,
      timing: { status: 'unavailable' },
    });
    expect(unavailableTiming.status).toBe('unavailable');
    expect(unavailableTiming.ruleTestJoinStatus).toBe('complete');
    expect(unavailableTiming.alerts[0]).toMatchObject({
      testStatus: 'covered',
      passingFiring: ['case-early', 'case-late'],
      timingStatus: 'unavailable',
      firingWindowStatus: 'unavailable',
      unknownPassingFiring: ['case-early', 'case-late'],
    });

    const unavailableChanged = assessPromtoolFiringWindowCoverage({
      ...base,
      changed: { status: 'unavailable' },
    });
    expect(unavailableChanged.status).toBe('unavailable');
    expect(unavailableChanged.alerts).toEqual([]);

    // Deterministic under input reordering.
    const a = assessPromtoolFiringWindowCoverage({
      ruleEvidence: {
        headSha,
        inventory: { headSha, complete: true, paths: ['rules/b.yml', 'rules/a.yml'] },
        invocation: {
          headSha,
          status: 'executed',
          toolVersion: '2.54.0',
          files: [
            { path: 'rules/b.yml', diagnostics: [] },
            { path: 'rules/a.yml', diagnostics: [] },
          ],
        },
      },
      changed: {
        status: 'complete',
        revision: headSha,
        rules: [
          { file: 'rules/b.yml', group: 'b', alert: 'B', labels: {} },
          { file: 'rules/a.yml', group: 'a', alert: 'A', labels: {} },
        ],
      },
      observations: {
        status: 'available',
        revision: headSha,
        ruleFiles: ['rules/b.yml', 'rules/a.yml'],
        cases: [
          {
            id: 'b-1',
            file: 'rules/b.yml',
            group: 'b',
            alert: 'B',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: {},
          },
          {
            id: 'a-1',
            file: 'rules/a.yml',
            group: 'a',
            alert: 'A',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: {},
          },
        ],
      },
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/b.yml',
            group: 'b',
            alert: 'B',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
          {
            file: 'rules/a.yml',
            group: 'a',
            alert: 'A',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
        ],
        cases: [
          {
            id: 'b-1',
            file: 'rules/b.yml',
            group: 'b',
            alert: 'B',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
          {
            id: 'a-1',
            file: 'rules/a.yml',
            group: 'a',
            alert: 'A',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 10_000,
          },
        ],
      },
    });
    const b = assessPromtoolFiringWindowCoverage({
      ruleEvidence: {
        headSha,
        inventory: { headSha, complete: true, paths: ['rules/a.yml', 'rules/b.yml'] },
        invocation: {
          headSha,
          status: 'executed',
          toolVersion: '2.54.0',
          files: [
            { path: 'rules/a.yml', diagnostics: [] },
            { path: 'rules/b.yml', diagnostics: [] },
          ],
        },
      },
      changed: {
        status: 'complete',
        revision: headSha,
        rules: [
          { file: 'rules/a.yml', group: 'a', alert: 'A', labels: {} },
          { file: 'rules/b.yml', group: 'b', alert: 'B', labels: {} },
        ],
      },
      observations: {
        status: 'available',
        revision: headSha,
        ruleFiles: ['rules/a.yml', 'rules/b.yml'],
        cases: [
          {
            id: 'a-1',
            file: 'rules/a.yml',
            group: 'a',
            alert: 'A',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: {},
          },
          {
            id: 'b-1',
            file: 'rules/b.yml',
            group: 'b',
            alert: 'B',
            outcome: 'passed',
            expectation: 'firing',
            expectedLabels: {},
          },
        ],
      },
      timing: {
        status: 'available',
        revision: headSha,
        rules: [
          {
            file: 'rules/a.yml',
            group: 'a',
            alert: 'A',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
          {
            file: 'rules/b.yml',
            group: 'b',
            alert: 'B',
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          },
        ],
        cases: [
          {
            id: 'a-1',
            file: 'rules/a.yml',
            group: 'a',
            alert: 'A',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 10_000,
          },
          {
            id: 'b-1',
            file: 'rules/b.yml',
            group: 'b',
            alert: 'B',
            outcome: 'passed',
            expectation: 'firing',
            activeFromMs: 0,
            evaluationIntervalMs: 5_000,
            expectedAtMs: 5_000,
          },
        ],
      },
    });
    expect(a).toEqual(b);

    // Rejects extra fields on unavailable timing, empty timing revision, and excessive timing work.
    expect(() =>
      assessPromtoolFiringWindowCoverage({
        ...base,
        timing: {
          status: 'unavailable',
          revision: headSha,
        } as unknown as PromtoolAlertTimingEvidence,
      }),
    ).toThrow();
    expect(() =>
      assessPromtoolFiringWindowCoverage({
        ...base,
        timing: { status: 'available', revision: '', rules: [], cases: [] },
      }),
    ).toThrow();
    expect(() =>
      assessPromtoolFiringWindowCoverage({
        ...base,
        timing: {
          status: 'available',
          revision: headSha,
          rules: Array.from({ length: 1_001 }, (_, index) => ({
            file: 'rules/api.yml',
            group: 'api',
            alert: `Alert${index}`,
            previousHoldMs: 5_000,
            currentHoldMs: 10_000,
          })),
          cases: Array.from({ length: 1_000 }, (_, index) => ({
            id: `case-${index}`,
            file: 'rules/api.yml',
            group: 'api',
            alert: 'Alert0',
            outcome: 'passed' as const,
            expectation: 'firing' as const,
          })),
        },
      }),
    ).toThrow();
  });
});
