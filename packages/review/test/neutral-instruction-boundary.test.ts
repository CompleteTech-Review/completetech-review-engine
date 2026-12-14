import { expect, it, vi } from 'vitest';
import {
  composeConsolidatedReview,
  MockModelGateway,
  runMockReview,
  type ReviewInput,
} from '../src/index.js';

it('keeps ordinary instruction data out of the gateway and published output', async () => {
  const input: ReviewInput = {
    tenantId: 'tenant',
    repository: 'org/repo',
    pullRequestNumber: 1,
    headSha: 'a'.repeat(40),
    files: [],
  };
  const marker = 'NEUTRAL_ORCHARD_MARKER';
  const gateway = new MockModelGateway();
  const spy = vi.spyOn(gateway, 'complete');
  const baseline = await runMockReview(input);
  const result = await runMockReview({ ...input, customInstructions: marker }, gateway);

  expect(spy).toHaveBeenCalledWith({ headSha: input.headSha, files: [] });
  expect(result.policy).toEqual(baseline.policy);
  expect(result.findings).toEqual(baseline.findings);
  expect(result.instructionAssessment).toMatchObject({ sourceKind: 'mock_input', findingIds: [] });
  const payload = composeConsolidatedReview(result);
  expect(JSON.stringify({ result, payload, calls: spy.mock.calls })).not.toContain(marker);
});
