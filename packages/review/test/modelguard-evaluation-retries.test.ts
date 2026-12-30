import { describe, expect, it } from 'vitest';
import { adaptModelGuardEvaluationRetries } from '../src/modelguard-evaluation-retries.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const base = () => ({
  scope,
  finding: { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'model_inferred' as const },
  tool: 'promptfoo' as const,
  tier: 1 as const,
  source: 'test' as const,
  complete: true,
  selected: { revision: 'rev-1', caseId: 'case-1', outputId: 'output-2', attemptId: 'attempt-2' },
  outputLink: {
    revision: 'rev-1',
    caseId: 'case-1',
    outputId: 'output-2',
    headSha: scope.headSha,
    evidenceRef: 'selected-output-ref',
  },
  findingLink: {
    revision: 'rev-1',
    caseId: 'case-1',
    outputId: 'output-2',
    headSha: scope.headSha,
    findingId: 'finding-1',
    evidenceRef: 'finding-link-ref',
  },
  records: [
    {
      revision: 'rev-1',
      caseId: 'case-1',
      outputId: 'output-1',
      attemptId: 'attempt-1',
      assertionId: 'assertion-1',
      outcome: 'failed',
      evidenceRef: 'old-ref',
    },
    {
      revision: 'rev-1',
      caseId: 'case-1',
      outputId: 'output-2',
      attemptId: 'attempt-2',
      assertionId: 'assertion-1',
      outcome: 'passed',
      evidenceRef: 'pass-ref',
    },
  ],
});

describe('ModelGuard evaluation retry adapter', () => {
  it('does not apply an earlier failed assertion to the selected passing output', () => {
    const result = adaptModelGuardEvaluationRetries(base());
    expect(result.evidence).toEqual([
      expect.objectContaining({
        findingId: 'finding-1',
        outcome: 'passed',
        evidenceRef: 'pass-ref',
      }),
    ]);
    expect(result.evidence).not.toContainEqual(expect.objectContaining({ evidenceRef: 'old-ref' }));
  });

  it('binds reused case names to the caller verified revision', () => {
    const value = base();
    value.records.push({
      ...value.records[1]!,
      revision: 'rev-0',
      outputId: 'another-output',
      attemptId: 'attempt-9',
      outcome: 'failed',
      evidenceRef: 'other-revision-ref',
    });
    expect(adaptModelGuardEvaluationRetries(value).evidence).toHaveLength(1);
    expect(
      adaptModelGuardEvaluationRetries({
        ...value,
        selected: { ...value.selected, revision: 'rev-0' },
      }).evidence,
    ).toEqual([]);
  });

  it('keeps mixed assertion outcomes attached to the selected attempt', () => {
    const value = base();
    value.records.push({
      ...value.records[1]!,
      assertionId: 'assertion-2',
      outcome: 'failed',
      evidenceRef: 'fail-ref',
    });
    expect(
      adaptModelGuardEvaluationRetries(value)
        .evidence.map((item) => item.outcome)
        .sort(),
    ).toEqual(['passed', 'reproduced']);
  });

  it('keeps unavailable selected evidence inconclusive and distinguishes complete absence', () => {
    const value = base();
    value.records = [];
    expect(adaptModelGuardEvaluationRetries(value).evidence).toEqual([
      expect.objectContaining({ outcome: 'inconclusive', evidenceRef: 'selected-output-ref' }),
    ]);
    expect(
      adaptModelGuardEvaluationRetries({ ...value, complete: false }).evidence[0]?.outcome,
    ).toBe('inconclusive');
    expect(
      adaptModelGuardEvaluationRetries({
        ...value,
        selected: undefined,
        outputLink: undefined,
        findingLink: undefined,
      }).evidence,
    ).toEqual([]);
  });

  it('rejects stale heads and conflicting identity references', () => {
    const value = base();
    expect(() =>
      adaptModelGuardEvaluationRetries({
        ...value,
        outputLink: { ...value.outputLink, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
    value.records.push({ ...value.records[1]!, evidenceRef: 'conflicting-ref' });
    expect(() => adaptModelGuardEvaluationRetries(value)).toThrow();
  });

  it('requires both independent links and emits no observations when either is missing', () => {
    const value = base();
    expect(adaptModelGuardEvaluationRetries({ ...value, findingLink: undefined }).evidence).toEqual(
      [],
    );
    expect(adaptModelGuardEvaluationRetries({ ...value, outputLink: undefined }).evidence).toEqual(
      [],
    );
    expect(
      adaptModelGuardEvaluationRetries({
        ...value,
        findingLink: { ...value.findingLink, findingId: 'other' },
      }).evidence,
    ).toEqual([]);
  });

  it('accepts DeepEval and omits fixture payload text from returned evidence', () => {
    const value = { ...base(), tool: 'deepeval' as const };
    value.records[1] = {
      ...value.records[1]!,
      outcome: 'failed',
      prompt: 'private prompt',
      output: 'private output',
      message: 'private message',
    } as (typeof value.records)[number];
    const result = adaptModelGuardEvaluationRetries(value);
    expect(result.evidence[0]).toMatchObject({ tool: 'deepeval', outcome: 'reproduced' });
    expect(JSON.stringify(result)).not.toMatch(/private (prompt|output|message)/);
  });
});
