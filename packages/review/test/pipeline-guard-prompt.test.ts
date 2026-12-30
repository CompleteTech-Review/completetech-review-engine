import { buildSharedSpecialistPrefix } from '@ctr/core';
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
    expect(buildPipelineGuardPrompt(context).slice(0, 2)).toEqual(
      buildSharedSpecialistPrefix(context),
    );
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
  it('places the shared specialist prefix first unchanged and specialist instructions after it', () => {
    const context = 'ctr-shared-pr-context-v1\n{"example":"untrusted"}';
    const messages = buildPipelineGuardPrompt(context);
    expect(messages).toHaveLength(3);
    expect(messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
    expect(messages[0]).toEqual(buildSharedSpecialistPrefix(context)[0]);
    expect(messages[1]).toEqual({ role: 'user', content: context });
    expect(messages[2]?.role).toBe('user');
    expect(messages[2]?.content).toContain('broken-workflow');
    expect(messages[2]?.content).toContain('unsafe-ci-pattern');
    expect(messages[2]?.content).toContain('nonreproducible-build');
    expect(messages[2]?.content).toContain('untrusted');
    expect(messages[2]?.content).toContain('static_tool');
    expect(messages[2]?.content).toContain('test_reproduced');
    expect(messages[2]?.content).toContain('model_inferred');
  });
  it('rejects missing or malformed context', () => {
    expect(() => buildPipelineGuardPrompt('')).toThrow(TypeError);
    expect(() => buildPipelineGuardPrompt('ctr-shared-pr-context-v1')).toThrow(TypeError);
    expect(() => buildPipelineGuardPrompt('{"example":"untrusted"}')).toThrow(TypeError);
  });
});
