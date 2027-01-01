import { describe, expect, it } from 'vitest';
import { assessModelGuardPromptfooAssertions as assess } from '../src/promptfoo-assertion-attribution.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const result = (extra: Record<string, unknown> = {}) => ({
  evaluationId: 'eval-1',
  promptRevision: 'prompt-rev-1',
  caseId: 'case-1',
  assertionId: 'assertion-1',
  status: 'failed',
  ...extra,
});
const association = (extra: Record<string, unknown> = {}) => ({
  ...scope,
  evaluationId: 'eval-1',
  promptRevision: 'prompt-rev-1',
  caseId: 'case-1',
  assertionId: 'assertion-1',
  findingId: finding.id,
  source: 'test',
  evidenceRef: 'opaque-ref-1',
  ...extra,
});
const run = (results: unknown[], associations: unknown[], options: Record<string, unknown> = {}) =>
  assess({ scope, finding, results, associations, complete: true, ...options });

describe('ModelGuard promptfoo assertion attribution', () => {
  it('promotes only the independently linked failed assertion in a mixed case', () => {
    const passed = result({ assertionId: 'assertion-pass', status: 'passed' });
    const failed = result();
    const output = run([passed, failed], [association()]);
    expect(output).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['opaque-ref-1'],
    });
  });

  it('keeps reused assertion labels separate across prompts and revisions', () => {
    const otherPrompt = result({ promptRevision: 'prompt-rev-2' });
    const otherCase = result({ caseId: 'case-2' });
    expect(run([otherPrompt], [association()]).evidenceRefs).toEqual([]);
    expect(run([otherCase], [association()]).evidenceRefs).toEqual([]);
  });

  it('treats errors as inconclusive and keeps missing coverage distinct from confirmed absence', () => {
    expect(run([result({ status: 'error' })], [association()]).evidenceRefs).toEqual([]);
    const missing = run([], [], { complete: false });
    expect(missing.evidenceLevel).toBe('model_inferred');
    expect(missing.card).toContain('unknown');
    const confirmedAbsent = run([], [], { complete: true });
    expect(confirmedAbsent.card).toContain('No CI evidence is available');
  });

  it('quarantines conflicting duplicate observations and duplicate bindings', () => {
    expect(run([result(), result({ status: 'passed' })], [association()]).evidenceRefs).toEqual([]);
    expect(
      run([result()], [association(), association({ evidenceRef: 'opaque-ref-2' })]).evidenceRefs,
    ).toEqual([]);
  });

  it('rejects stale authorized scope and preserves stronger prior evidence', () => {
    expect(() => run([result()], [association({ headSha: 'b'.repeat(40) })])).toThrow();
    expect(() =>
      assess({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        results: [result()],
        associations: [association()],
        complete: true,
      }),
    ).toThrow();
    const stronger = assess({
      scope,
      finding: { ...finding, evidenceLevel: 'runtime_verified' },
      results: [result()],
      associations: [association()],
      complete: true,
    });
    expect(stronger.evidenceLevel).toBe('runtime_verified');
  });

  it('rejects raw prompt and response fields', () => {
    expect(() => run([result({ prompt: 'private prompt' })], [association()])).toThrow();
    expect(() => run([result({ response: 'private response' })], [association()])).toThrow();
  });
});
