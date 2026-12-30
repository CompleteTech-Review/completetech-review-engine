import { describe, expect, it } from 'vitest';
import { evaluateDocSmithExampleCases } from '../src/docsmith-example-cases.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const reviewScope = { installationId: 1, repositoryId: 2 };
const finding = {
  id: 'finding-1',
  evidenceLevel: 'static_tool' as const,
  reviewScope,
  headSha: scope.headSha,
};
const identity = { documentPath: 'guides/one.md', exampleId: 'install', suite: 'docs' };
const observation = {
  ...scope,
  ...identity,
  status: 'failed' as const,
  runComplete: true,
};
const association = { ...scope, ...identity, findingId: finding.id };
const input = {
  scope,
  complete: true,
  findings: [finding],
  evidence: [],
  observations: [observation],
  associations: [association],
};

describe('DocSmith example case binding', () => {
  it('promotes only a uniquely associated failed completed case', () => {
    expect(evaluateDocSmithExampleCases(input).cards[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('distinguishes repeated example IDs in different document paths and suites', () => {
    const second = { ...identity, documentPath: 'guides/two.md' };
    const result = evaluateDocSmithExampleCases({
      ...input,
      findings: [finding, { ...finding, id: 'finding-2' }],
      observations: [observation, { ...observation, ...second }],
      associations: [association, { ...association, ...second, findingId: 'finding-2' }],
    });
    expect(result.cards.map((card) => card.evidenceLevel)).toEqual([
      'test_reproduced',
      'test_reproduced',
    ]);
  });

  it('does not promote an ambiguous observation identity', () => {
    const result = evaluateDocSmithExampleCases({
      ...input,
      observations: [observation, observation],
    });
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
  });

  it('does not promote an ambiguous association identity', () => {
    const result = evaluateDocSmithExampleCases({
      ...input,
      findings: [finding, { ...finding, id: 'finding-2' }],
      associations: [association, { ...association, findingId: 'finding-2' }],
    });
    expect(result.cards.map((card) => card.evidenceLevel)).toEqual(['static_tool', 'static_tool']);
  });

  it.each([
    { status: 'passed' as const, runComplete: true },
    { status: 'skipped' as const, runComplete: true },
    { status: 'failed' as const, runComplete: false },
  ])('does not promote $status with runComplete=$runComplete', (state) => {
    const result = evaluateDocSmithExampleCases({
      ...input,
      observations: [{ ...observation, ...state }],
    });
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
  });

  it('requires exact scope agreement on observations and associations', () => {
    for (const changed of [
      { observations: [{ ...observation, headSha: 'b'.repeat(40) }] },
      { associations: [{ ...association, repositoryId: 9 }] },
      { associations: [{ ...association, installationId: 9 }] },
    ]) {
      expect(() => evaluateDocSmithExampleCases({ ...input, ...changed })).toThrow(
        /scope mismatch/,
      );
    }
  });

  it('keeps unrelated evidence and does not let it promote a finding', () => {
    const result = evaluateDocSmithExampleCases({
      ...input,
      observations: [{ ...observation, documentPath: 'guides/unrelated.md' }],
      evidence: [
        {
          ...scope,
          tool: 'typedoc-build',
          tier: 1,
          source: 'test',
          outcome: 'failed',
          findingId: null,
        },
      ],
    });
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
    expect(result.summary).toBe('CI evidence available.');
  });

  it('keeps availability unknown for partial collection and absence for a complete empty snapshot', () => {
    const partial = evaluateDocSmithExampleCases({
      ...input,
      complete: false,
      observations: [],
      associations: [],
    });
    expect(partial.summary).toBe('CI evidence availability is unknown.');
    expect(partial.cards[0]?.ciEvidence).toBe('CI evidence availability is unknown.');
    const absent = evaluateDocSmithExampleCases({ ...input, observations: [], associations: [] });
    expect(absent.summary).toBe('No CI evidence available.');
    expect(absent.cards[0]?.ciEvidence).toBe('No CI evidence available.');
  });

  it('rejects stale finding scope and emits no raw case text', () => {
    expect(() =>
      evaluateDocSmithExampleCases({
        ...input,
        findings: [{ ...finding, headSha: 'b'.repeat(40) }],
      }),
    ).toThrow(/scope mismatch/);
    const result = evaluateDocSmithExampleCases(input);
    expect(JSON.stringify(result)).not.toMatch(/stdout|failure message|example source/);
  });
});
