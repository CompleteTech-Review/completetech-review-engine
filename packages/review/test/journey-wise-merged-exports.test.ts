import { expect, it } from 'vitest';
import {
  buildJourneyWisePrompt,
  evaluateJourneyWiseCi,
  JOURNEY_WISE_FINDING_TYPES,
  JourneyWiseResponseSchema,
} from '../src/index.js';

it('exports both JourneyWise CI evaluation and the review contract', () => {
  expect(
    evaluateJourneyWiseCi({
      scope: { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) },
      finding: { id: 'finding', evidenceLevel: 'model_inferred' },
      complete: true,
      evidence: [],
    }).notice,
  ).toBe('No CI evidence was available.');
  expect(buildJourneyWisePrompt('ctr-shared-pr-context-v1\n{}')).toContain('JourneyWise');
  expect(Object.keys(JOURNEY_WISE_FINDING_TYPES).length).toBeGreaterThan(0);
  expect(JourneyWiseResponseSchema.safeParse({ findings: [] }).success).toBe(true);
});
