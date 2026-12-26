import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  buildPerfLensPrompt,
  createMergeGroupCheckReporter,
  createSnapshotRetrieval,
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
  planIncrementalReview,
  projectVisualGuardEvidence,
  type VisualGuardEvidence,
} from '../src/index.js';

describe('public review exports', () => {
  it('exports the merge-group reporter alongside snapshot retrieval, VisualGuard, incremental review and PerfLens', () => {
    expect(createMergeGroupCheckReporter).toBeTypeOf('function');
    expect(createSnapshotRetrieval).toBeTypeOf('function');
    expect(projectVisualGuardEvidence).toBeTypeOf('function');
    expectTypeOf(projectVisualGuardEvidence)
      .parameter(1)
      .toEqualTypeOf<readonly VisualGuardEvidence[]>();
    expect(planIncrementalReview).toBeTypeOf('function');
    expect(buildPerfLensPrompt).toBeTypeOf('function');
    expect(Object.keys(PERF_LENS_FINDING_TYPES).length).toBeGreaterThan(0);
    expect(PerfLensResponseSchema.parse).toBeTypeOf('function');
  });
});
