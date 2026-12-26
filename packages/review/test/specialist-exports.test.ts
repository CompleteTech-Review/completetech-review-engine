import { expect, it } from 'vitest';
import {
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
  buildPerfLensPrompt,
  projectVisualGuardEvidence,
} from '../src/index.js';

it('exposes both VisualGuard and PerfLens through the review entry point', () => {
  expect(
    projectVisualGuardEvidence(
      { headSha: 'a'.repeat(40), fingerprint: 'f', evidenceLevel: 'static_tool' },
      [],
    ).card,
  ).toContain('No matching CI evidence');
  expect(buildPerfLensPrompt('ctr-shared-pr-context-v1\n{}')).toContain('PerfLens');
  expect(PerfLensResponseSchema.safeParse({ findings: [] }).success).toBe(true);
  expect(Object.keys(PERF_LENS_FINDING_TYPES).length).toBeGreaterThan(0);
});
