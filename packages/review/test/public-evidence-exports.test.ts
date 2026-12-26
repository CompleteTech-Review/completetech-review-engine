import { expect, it } from 'vitest';
import {
  assessDataGuardEvidence,
  assessTrustKeeperCi,
  buildJourneyWisePrompt,
  buildPerfLensPrompt,
  evaluateApiShieldCi,
  evaluateDocSmithCi,
  evaluateJourneyWiseCi,
  evaluatePipelineGuardEvidence,
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
  pipelineGuardCiEvidenceText,
  JourneyWiseResponseSchema,
} from '../src/index.js';

it('exports both PipelineGuard evidence and the PerfLens review contract', () => {
  expect(typeof evaluatePipelineGuardEvidence).toBe('function');
  expect(pipelineGuardCiEvidenceText('none')).toBe('No CI evidence is available.');
  expect(typeof buildPerfLensPrompt).toBe('function');
  expect(Object.keys(PERF_LENS_FINDING_TYPES).length).toBeGreaterThan(0);
  expect(PerfLensResponseSchema.safeParse({ findings: [] }).success).toBe(true);
});

it('exports APIShield alongside DocSmith and JourneyWise CI', () => {
  const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
  expect(
    evaluateApiShieldCi({ scope, complete: true, findings: [], evidence: [] }).summary,
  ).toContain('No CI evidence');
  expect(typeof evaluateDocSmithCi).toBe('function');
  expect(typeof evaluateJourneyWiseCi).toBe('function');
});

it('keeps TrustKeeper and the new main branch review contracts public together', () => {
  expect(typeof assessTrustKeeperCi).toBe('function');
  expect(typeof assessDataGuardEvidence).toBe('function');
  expect(typeof buildJourneyWisePrompt).toBe('function');
  expect(JourneyWiseResponseSchema.safeParse({ findings: [] }).success).toBe(true);
});
