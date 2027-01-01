import { describe, expect, it } from 'vitest';
import { evaluateTestPilotMutationEvidence } from '../src/testpilot-mutation-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'model_inferred' as const };
const mutant = {
  id: 'mutant-1',
  status: 'survived' as const,
  location: { path: 'src/example.ts', line: 8, column: 3 },
};
const base = {
  trustedScope: { ...scope, trusted: true as const },
  complete: true,
  findings: [finding],
  mutants: [mutant],
  associations: [{ mutantId: 'mutant-1', findingId: 'finding-1' }],
  confirmedTests: [],
};

describe('TestPilot Stryker mutation evidence adapter', () => {
  it('preserves distinct mutation outcomes and does not promote a survivor alone', () => {
    const result = evaluateTestPilotMutationEvidence({
      ...base,
      mutants: [
        { ...mutant, status: 'survived' },
        { ...mutant, id: 'mutant-2', status: 'killed' },
        { ...mutant, id: 'mutant-3', status: 'no-coverage' },
        { ...mutant, id: 'mutant-4', status: 'timeout' },
        { ...mutant, id: 'mutant-5', status: 'error' },
      ],
      associations: [],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.mutants.map(({ status }) => status)).toEqual([
      'survived',
      'killed',
      'no-coverage',
      'timeout',
      'error',
    ]);
    expect(result.summary).toMatch(/survived.*killed.*no coverage.*timed out.*execution error/i);
  });

  it('requires exact mutant identity and rejects duplicate mutant IDs even at identical locations', () => {
    expect(() =>
      evaluateTestPilotMutationEvidence({
        ...base,
        mutants: [mutant, { ...mutant, id: 'mutant-2' }],
        associations: [{ mutantId: 'missing', findingId: finding.id }],
      }),
    ).toThrow(/unknown mutant/i);
    expect(() =>
      evaluateTestPilotMutationEvidence({
        ...base,
        mutants: [mutant, { ...mutant, status: 'killed' }],
      }),
    ).toThrow(/duplicate mutant/i);
    const sameLocation = evaluateTestPilotMutationEvidence({
      ...base,
      mutants: [mutant, { ...mutant, id: 'mutant-2', status: 'killed' }],
      associations: [{ mutantId: 'mutant-2', findingId: finding.id }],
    });
    expect(sameLocation.mutants).toHaveLength(2);
    expect(sameLocation.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('rejects an untrusted scope and a wrong head in confirmed test evidence', () => {
    expect(() =>
      evaluateTestPilotMutationEvidence({
        ...base,
        trustedScope: { ...scope, trusted: false },
      }),
    ).toThrow(/trusted scope/i);
    expect(() =>
      evaluateTestPilotMutationEvidence({
        ...base,
        confirmedTests: [
          {
            id: 'test-1',
            headSha: 'b'.repeat(40),
            findingId: finding.id,
            outcome: 'failed',
            confirmed: true,
          },
        ],
      }),
    ).toThrow(/head/i);
  });

  it('promotes only on separately confirmed failed test evidence for the associated finding', () => {
    const confirmed = evaluateTestPilotMutationEvidence({
      ...base,
      confirmedTests: [
        {
          id: 'test-1',
          headSha: scope.headSha,
          findingId: finding.id,
          outcome: 'failed',
          confirmed: true,
        },
      ],
    });
    expect(confirmed.findings[0]?.evidenceLevel).toBe('test_reproduced');
    const passingControl = evaluateTestPilotMutationEvidence({
      ...base,
      confirmedTests: [
        {
          id: 'control-1',
          headSha: scope.headSha,
          findingId: finding.id,
          outcome: 'passed',
          confirmed: true,
        },
      ],
    });
    expect(passingControl.findings[0]?.evidenceLevel).toBe('model_inferred');
    const unconfirmed = evaluateTestPilotMutationEvidence({
      ...base,
      confirmedTests: [
        {
          id: 'test-2',
          headSha: scope.headSha,
          findingId: finding.id,
          outcome: 'failed',
          confirmed: false,
        },
      ],
    });
    expect(unconfirmed.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('keeps missing correlation and incomplete runs visible and non-promoting', () => {
    const unmatched = evaluateTestPilotMutationEvidence({
      ...base,
      associations: [],
      confirmedTests: [
        {
          id: 'test-1',
          headSha: scope.headSha,
          findingId: finding.id,
          outcome: 'failed',
          confirmed: true,
        },
      ],
    });
    expect(unmatched.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(unmatched.findings[0]?.card).toMatch(/no independently associated/i);
    const incomplete = evaluateTestPilotMutationEvidence({
      ...base,
      complete: false,
      confirmedTests: [
        {
          id: 'test-1',
          headSha: scope.headSha,
          findingId: finding.id,
          outcome: 'failed',
          confirmed: true,
        },
      ],
    });
    expect(incomplete.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(incomplete.summary).toMatch(/incomplete/i);
    expect(incomplete.findings[0]?.card).toMatch(/incomplete/i);
  });
});
