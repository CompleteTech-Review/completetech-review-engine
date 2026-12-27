import { describe, expect, it } from 'vitest';
import { assessResilienceGuardCi } from '../src/resilience-ci.js';
import { assessResilienceGuardCi as publicAssessment } from '../src/index.js';

const scope = { tenantId: 'tenant', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const observation = {
  ...scope,
  findingId: 'finding',
  tool: 'toxiproxy',
  origin: 'action',
  tier: 1,
  source: 'test',
  outcome: 'reproduced',
  evidenceRef: 'ref-b',
};
const input = { scope, finding, complete: true, evidence: [observation] };

describe('ResilienceGuard CI evidence', () => {
  it('exports the assessment from the package entry point', () => {
    expect(publicAssessment(input)).toEqual(assessResilienceGuardCi(input));
  });
  it('accepts trusted normalized sources and raises for a matching reproduced test or verified runtime', () => {
    for (const tool of ['toxiproxy', 'chaos-mesh', 'litmus', 'fault-hook-tests']) {
      for (const origin of ['action', 'alert', 'check-run']) {
        expect(
          assessResilienceGuardCi({ ...input, evidence: [{ ...observation, tool, origin }] })
            .evidenceLevel,
        ).toBe('test_reproduced');
      }
    }
    expect(
      assessResilienceGuardCi({
        ...input,
        evidence: [{ ...observation, tier: 2, source: 'runtime', outcome: 'verified' }],
      }).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      assessResilienceGuardCi({
        ...input,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
      }).evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('does not promote unrelated, passing, inconclusive or context-only observations', () => {
    for (const item of [
      { ...observation, findingId: 'other' },
      { ...observation, outcome: 'passed' },
      { ...observation, outcome: 'inconclusive' },
      { ...observation, findingId: null },
      { ...observation, source: 'runtime', outcome: 'reproduced' },
      { ...observation, source: 'test', outcome: 'verified' },
    ]) {
      const result = assessResilienceGuardCi({ ...input, evidence: [item] });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toMatch(/none.*support/i);
      expect(result.summary).toBe(result.card);
    }
  });
  it('distinguishes absence, incomplete availability and nonmatching records', () => {
    const empty = assessResilienceGuardCi({ ...input, evidence: [] });
    expect(empty.card).toMatch(/no CI evidence/i);
    expect(empty.summary).toBe(empty.card);
    for (const evidence of [[], [observation]]) {
      const partial = assessResilienceGuardCi({ ...input, complete: false, evidence });
      expect(partial.evidenceLevel).toBe('static_tool');
      expect(partial.evidenceRefs).toEqual([]);
      expect(partial.card).toMatch(/unknown/i);
      expect(partial.card).toMatch(/incomplete/i);
      expect(partial.summary).toBe(partial.card);
    }
  });
  it('deduplicates and sorts only matching references', () => {
    expect(
      assessResilienceGuardCi({
        ...input,
        evidence: [
          observation,
          { ...observation, evidenceRef: 'ref-a' },
          observation,
          { ...observation, findingId: 'other' },
        ],
      }).evidenceRefs,
    ).toEqual(['ref-a', 'ref-b']);
  });
  it('rejects scope mismatches and invalid observations without mutating input', () => {
    for (const change of [
      { tenantId: 'other' },
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { tool: 'other' },
      { origin: 'other' },
      { source: 'other' },
      { outcome: 'other' },
      { findingId: ' finding' },
      { evidenceRef: '' },
    ]) {
      const bad = { ...input, evidence: [observation, { ...observation, ...change }] };
      const before = structuredClone(bad);
      expect(() => assessResilienceGuardCi(bad)).toThrow();
      expect(bad).toEqual(before);
    }
    expect(() =>
      assessResilienceGuardCi({ ...input, finding: { ...finding, headSha: 'b'.repeat(40) } }),
    ).toThrow();
    expect(() =>
      assessResilienceGuardCi({ ...input, scope: { ...scope, headSha: 'b'.repeat(40) } }),
    ).toThrow();
  });
});
