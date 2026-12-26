import { expect, it } from 'vitest';
import {
  buildPerfLensPrompt,
  createSnapshotRetrieval,
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
} from '../src/index.js';

it('exports snapshot retrieval and the PerfLens contract together', () => {
  expect(createSnapshotRetrieval([{ path: 'a', content: 'snapshot' }]).read('a')).toBe('snapshot');
  expect(buildPerfLensPrompt('ctr-shared-pr-context-v1\n{}')).toContain('PerfLens');
  expect(Object.keys(PERF_LENS_FINDING_TYPES).length).toBeGreaterThan(0);
  expect(PerfLensResponseSchema.safeParse({ findings: [] }).success).toBe(true);
});
