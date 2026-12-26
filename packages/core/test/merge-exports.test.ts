import { describe, expect, it } from 'vitest';
import {
  API_SHIELD_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  buildApiShieldPrompt,
  buildCleanCodePrompt,
  CleanCodeFindingSchema,
  CLEAN_CODE_MAX_EVIDENCE,
  TEST_PILOT_MAX_EVIDENCE,
  TestPilotFindingSchema,
  testPilotPrompt,
  calculateSnapshotReviewUnitsV1,
} from '../src/index.js';

describe('merged core exports', () => {
  it('retains the CleanCode contract and snapshot review quote exports', () => {
    expect(buildCleanCodePrompt('context')).toContain('CleanCode review rubric');
    expect(CleanCodeFindingSchema.safeParse({}).success).toBe(false);
    expect(typeof calculateSnapshotReviewUnitsV1).toBe('function');
  });

  it('exports both CleanCode and TestPilot review contracts', () => {
    expect(CLEAN_CODE_MAX_EVIDENCE['dead-code']).toBe('static_tool');
    expect(TEST_PILOT_MAX_EVIDENCE['coverage-gap']).toBe('model_inferred');
    expect(TestPilotFindingSchema.safeParse({}).success).toBe(false);
    expect(testPilotPrompt('context')[2]?.content).toContain('TestPilot');
  });

  it('retains the APIShield contract alongside CleanCode', () => {
    expect(buildApiShieldPrompt('ctr-shared-pr-context-v1\ncontext')[1].content).toContain(
      'APIShield',
    );
    expect(ApiShieldFindingSchema.safeParse({}).success).toBe(false);
    expect(API_SHIELD_MAX_EVIDENCE['contract-defect']).toBe('runtime_verified');
  });
});
