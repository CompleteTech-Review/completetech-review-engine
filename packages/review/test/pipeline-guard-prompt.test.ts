import { describe, expect, it } from 'vitest';
import {
  buildPipelineGuardPrompt,
  createMergeGroupCheckReporter,
  evaluateDocSmithCi,
  evaluatePipelineGuardEvidence,
  pipelineGuardCiEvidenceText,
  createSnapshotRetrieval,
  projectVisualGuardEvidence,
  buildPerfLensPrompt,
  PERF_LENS_FINDING_TYPES,
  PerfLensResponseSchema,
} from '../src/index.js';

describe('PipelineGuard prompt', () => {
  it('exports PipelineGuard, DocSmith and peer specialist contracts from the review entry point', () => {
    const context = 'ctr-shared-pr-context-v1\n{}';
    const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
    expect(buildPipelineGuardPrompt(context)[0]?.content).toBe(context);
    expect(createMergeGroupCheckReporter).toBeTypeOf('function');
    expect(evaluateDocSmithCi({ scope, complete: true, findings: [], evidence: [] }).summary).toBe(
      'No CI evidence available.',
    );
    expect(
      evaluatePipelineGuardEvidence(
        { scope, complete: true, evidence: [] },
        { fingerprint: 'f', headSha: scope.headSha, evidenceLevel: 'model_inferred' },
        scope,
      ).ciEvidence,
    ).toBe('none');
    expect(pipelineGuardCiEvidenceText('none')).toBe('No CI evidence is available.');
    expect(createSnapshotRetrieval([{ path: 'a', content: 'snapshot' }]).read('a')).toBe(
      'snapshot',
    );
    expect(
      projectVisualGuardEvidence(
        { headSha: 'a'.repeat(40), fingerprint: 'f', evidenceLevel: 'static_tool' },
        [],
      ).card,
    ).toContain('No matching CI evidence');
    expect(buildPerfLensPrompt(context)).toContain('PerfLens');
    expect(PERF_LENS_FINDING_TYPES['performance-regression']).toBe('runtime_verified');
    expect(PerfLensResponseSchema.parse({ findings: [] })).toEqual({ findings: [] });
  });
  it('places shared context first unchanged and specialist instructions after it', () => {
    const context = 'ctr-shared-pr-context-v1\n{"example":"untrusted"}';
    const messages = buildPipelineGuardPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    expect(messages[1]?.content).toContain('broken-workflow');
    expect(messages[1]?.content).toContain('unsafe-ci-pattern');
    expect(messages[1]?.content).toContain('nonreproducible-build');
    expect(messages[1]?.content).toContain('untrusted');
  });
  it('rejects missing context', () => {
    expect(() => buildPipelineGuardPrompt('')).toThrow();
  });
});
