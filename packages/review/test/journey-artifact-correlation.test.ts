import { describe, expect, it } from 'vitest';
import { correlateJourneyWiseArtifacts } from '../src/journey-artifact-correlation.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const execution = {
  ...scope,
  runId: 'run-1',
  attempt: 1,
  project: 'chromium',
  caseId: 'checkout works',
  findingId: finding.id,
  outcome: 'test_reproduced' as const,
};
const attachment = {
  ...scope,
  ref: 'opaque-artifact-1',
  kind: 'screenshot' as const,
  runId: execution.runId,
  attempt: execution.attempt,
  project: execution.project,
  caseId: execution.caseId,
  findingId: finding.id,
};
const input = {
  scope,
  finding,
  sourceVerified: true,
  complete: true,
  executions: [execution],
  attachments: [attachment, { ...attachment, ref: 'opaque-artifact-2', kind: 'trace' as const }],
};

describe('JourneyWise run-bound artifact correlation', () => {
  it('attaches screenshot and trace only to the exact failed journey attempt', () => {
    const result = correlateJourneyWiseArtifacts(input);
    expect(result.assessment.evidenceLevel).toBe('test_reproduced');
    expect(result.assessment.evidenceRefs).toEqual([
      expect.stringMatching(/^journey:[a-f0-9]{64}$/),
      'opaque-artifact-1',
      'opaque-artifact-2',
    ]);
    expect(result.complete).toBe(true);
  });

  it('keeps attachments observational and does not let a previous attempt explain a retry', () => {
    const result = correlateJourneyWiseArtifacts({
      ...input,
      executions: [{ ...execution, attempt: 2, outcome: 'observed' }],
      attachments: [attachment],
    });
    expect(result.assessment.evidenceLevel).toBe('model_inferred');
    expect(result.assessment.evidenceRefs).toEqual([
      expect.stringMatching(/^journey:[a-f0-9]{64}$/),
    ]);
    expect(result.assessment.evidenceRefs).not.toContain('opaque-artifact-1');
    expect(result.complete).toBe(false);
  });

  it('distinguishes identical case names by project', () => {
    const other = { ...execution, project: 'webkit', outcome: 'observed' as const };
    const result = correlateJourneyWiseArtifacts({ ...input, executions: [execution, other] });
    expect(result.assessment.evidenceLevel).toBe('test_reproduced');
    expect(result.assessment.evidenceRefs).toContain('opaque-artifact-1');
  });

  it('rejects mismatched installation, repository, execution head, and finding head', () => {
    for (const change of [
      { installationId: 99 },
      { repositoryId: 99 },
      { headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        correlateJourneyWiseArtifacts({ ...input, executions: [{ ...execution, ...change }] }),
      ).toThrow();
    }
    expect(() =>
      correlateJourneyWiseArtifacts({
        ...input,
        finding: { ...finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
  });

  it('marks orphan traces and conflicting references incomplete without returning them', () => {
    const orphan = {
      ...attachment,
      ref: 'orphan-trace',
      runId: 'missing-run',
      kind: 'trace' as const,
    };
    const conflict = { ...attachment, ref: 'opaque-artifact-1', attempt: 8 };
    const result = correlateJourneyWiseArtifacts({
      ...input,
      attachments: [attachment, orphan, conflict],
    });
    expect(result.complete).toBe(false);
    expect(result.assessment.evidenceRefs).toEqual([
      expect.stringMatching(/^journey:[a-f0-9]{64}$/),
    ]);
    expect(JSON.stringify(result)).not.toContain('orphan-trace');
  });

  it('rejects unverified sources, unsafe references, and oversized inventories', () => {
    expect(() => correlateJourneyWiseArtifacts({ ...input, sourceVerified: false })).toThrow();
    expect(() =>
      correlateJourneyWiseArtifacts({
        ...input,
        attachments: [{ ...attachment, ref: 'https://private.example/artifact' }],
      }),
    ).toThrow();
    expect(() =>
      correlateJourneyWiseArtifacts({ ...input, executions: Array(1001).fill(execution) }),
    ).toThrow();
  });
});
