import { expect, it } from 'vitest';
import {
  evaluateDocSmithCi,
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
  buildPerfLensPrompt,
  createSnapshotRetrieval,
  projectResultHistory,
  projectVisualGuardEvidence,
} from '../src/index.js';

it('exposes DocSmith, VisualGuard, snapshot retrieval and PerfLens through the review entry point', () => {
  expect(
    evaluateDocSmithCi({
      scope: { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) },
      complete: true,
      findings: [],
      evidence: [],
    }).summary,
  ).toBe('No CI evidence available.');
  expect(PerfLensResponseSchema.parse({ findings: [] })).toEqual({ findings: [] });
  expect(PERF_LENS_FINDING_TYPES['performance-regression']).toBe('runtime_verified');
  expect(buildPerfLensPrompt('ctr-shared-pr-context-v1\n{}')).toContain('PerfLens');
  const visual = projectVisualGuardEvidence(
    { headSha: 'a'.repeat(40), fingerprint: 'f', evidenceLevel: 'static_tool' },
    [],
  );
  expect(visual.card).toContain('No matching CI evidence');
  expect(visual.evidenceLevel).toBe('static_tool');
  expect(createSnapshotRetrieval([]).list()).toEqual([]);
  expect(createSnapshotRetrieval([{ path: 'a', content: 'snapshot' }]).read('a')).toBe('snapshot');
});

it('exports result history and keeps missing current work incomplete', () => {
  expect(
    projectResultHistory({ headSha: 'a'.repeat(40), requiredAgents: ['review'], results: [] })
      .conclusion,
  ).toBe('incomplete');
});
