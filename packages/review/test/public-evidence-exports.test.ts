import { expect, it } from 'vitest';
import {
  buildPerfLensPrompt,
  evaluatePipelineGuardEvidence,
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
  pipelineGuardCiEvidenceText,
} from '../src/index.js';

it('exports both PipelineGuard evidence and the PerfLens review contract', () => {
  expect(typeof evaluatePipelineGuardEvidence).toBe('function');
  expect(pipelineGuardCiEvidenceText('none')).toBe('No CI evidence is available.');
  expect(typeof buildPerfLensPrompt).toBe('function');
  expect(Object.keys(PERF_LENS_FINDING_TYPES).length).toBeGreaterThan(0);
  expect(PerfLensResponseSchema.safeParse({ findings: [] }).success).toBe(true);
});
