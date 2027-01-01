import { describe, expect, it } from 'vitest';
import { assessSignalIntegrationAssertionsForTenant } from '../src/signal-integration-assertions.js';

const scope = {
  tenantId: 'tenant-a',
  installationId: 11,
  repositoryId: 22,
  headSha: 'a'.repeat(40),
};
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' };
const binding = {
  ...scope,
  testRunId: 'run-1',
  tool: 'telemetry-integration-tests',
  tier: 1,
  origin: 'action',
  execution: 'executed',
  evidenceRef: 'artifact-1',
};
const assertion = {
  ...scope,
  testRunId: 'run-1',
  testCaseId: 'case-1',
  assertionId: 'assertion-1',
  findingId: finding.id,
  outcome: 'failed',
};
const input = { scope, finding, complete: true, assertions: [assertion], bindings: [binding] };

describe('SignalWatch telemetry integration assertions', () => {
  it('matches assertions independently inside one test case', () => {
    const result = assessSignalIntegrationAssertionsForTenant({
      ...input,
      assertions: [assertion, { ...assertion, assertionId: 'assertion-2', outcome: 'passed' }],
    });
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['artifact-1'],
    });
    expect(result.card).toContain('Matching CI evidence');
    expect(result.summary).toBe(result.card);
  });

  it('deduplicates repeated evidence references from distinct bound runs', () => {
    const second = { ...assertion, testRunId: 'run-2', assertionId: 'assertion-2' };
    const result = assessSignalIntegrationAssertionsForTenant({
      ...input,
      assertions: [assertion, second],
      bindings: [binding, { ...binding, testRunId: 'run-2' }],
    });
    expect(result.evidenceRefs).toEqual(['artifact-1']);
    expect(result.evidenceLevel).toBe('test_reproduced');
  });

  it('checks all tenants before projecting, including a later foreign record', () => {
    expect(() =>
      assessSignalIntegrationAssertionsForTenant({
        ...input,
        assertions: [assertion, { ...assertion, assertionId: 'later', tenantId: 'tenant-b' }],
      }),
    ).toThrow(/tenant mismatch/);
    expect(() =>
      assessSignalIntegrationAssertionsForTenant({
        ...input,
        bindings: [binding, { ...binding, testRunId: 'later', tenantId: 'tenant-b' }],
      }),
    ).toThrow(/tenant mismatch/);
  });

  it('does not reproduce skipped assertions or nonexecuted runs', () => {
    for (const [assertionOutcome, execution] of [
      ['skipped', 'executed'],
      ['failed', 'skipped'],
      ['failed', 'failed'],
    ]) {
      const result = assessSignalIntegrationAssertionsForTenant({
        ...input,
        assertions: [{ ...assertion, outcome: assertionOutcome }],
        bindings: [{ ...binding, execution }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('requires run and full tenant installation repository and head agreement', () => {
    for (const change of [
      { testRunId: 'other' },
      { installationId: 12 },
      { repositoryId: 23 },
      { headSha: 'b'.repeat(40) },
    ]) {
      const result = assessSignalIntegrationAssertionsForTenant({
        ...input,
        bindings: [{ ...binding, ...change }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('distinguishes incomplete collection from complete absence in card and summary', () => {
    const incomplete = assessSignalIntegrationAssertionsForTenant({
      ...input,
      complete: false,
      assertions: [],
      bindings: [],
    });
    expect(incomplete.card).toContain('unknown');
    expect(incomplete.summary).toBe(incomplete.card);

    const absent = assessSignalIntegrationAssertionsForTenant({
      ...input,
      assertions: [],
      bindings: [],
    });
    expect(absent.card).toContain('No CI evidence');
    expect(absent.summary).toBe(absent.card);
  });

  it('rejects unsanitized or unbounded identities and extra telemetry payload fields', () => {
    expect(() =>
      assessSignalIntegrationAssertionsForTenant({
        ...input,
        assertions: [{ ...assertion, testCaseId: 'https://collector.example/path' }],
      }),
    ).toThrow();
    expect(() =>
      assessSignalIntegrationAssertionsForTenant({
        ...input,
        assertions: [{ ...assertion, rawLog: 'private diagnostic' }],
      }),
    ).toThrow();
  });
});
