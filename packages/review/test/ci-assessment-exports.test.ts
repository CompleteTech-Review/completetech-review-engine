import { describe, expect, it } from 'vitest';
import {
  assessDataStewardCi,
  assessScaleArchitectEvidence,
  evaluateTestPilotCi,
  evaluateCostWiseCi,
  assessShipReadyEvidence,
  assessModelGuardCi,
  evaluateSupplyShieldCi,
  evaluateSupplyShieldFindingCi,
  evaluateRecoveryGuardEvidence,
  recoveryGuardCiEvidenceText,
  planMergeGroupReview,
  LOCALE_GUARD_FINDING_TYPES,
  LocaleGuardFindingSchema,
  LocaleGuardResponseSchema,
  buildLocaleGuardPrompt,
  createPerAgentChecks,
} from '../src/index.js';

describe('CI assessment exports', () => {
  it('exposes both DataSteward and ScaleArchitect assessments', () => {
    expect(assessDataStewardCi).toBeTypeOf('function');
    expect(assessScaleArchitectEvidence).toBeTypeOf('function');
  });

  it('keeps the TestPilot and main branch exports together', () => {
    for (const fn of [
      evaluateTestPilotCi,
      evaluateCostWiseCi,
      assessShipReadyEvidence,
      assessModelGuardCi,
      evaluateSupplyShieldCi,
      evaluateSupplyShieldFindingCi,
      evaluateRecoveryGuardEvidence,
      recoveryGuardCiEvidenceText,
      planMergeGroupReview,
      buildLocaleGuardPrompt,
      createPerAgentChecks,
    ])
      expect(fn).toBeTypeOf('function');
    expect(LOCALE_GUARD_FINDING_TYPES).toBeDefined();
    expect(LocaleGuardFindingSchema).toBeDefined();
    expect(LocaleGuardResponseSchema).toBeDefined();
  });
});
