import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { assessArchUnitEvidence } from '../src/archunit.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const rule = { classname: 'ArchitectureTest', name: 'layers' };
const report = (status = '<failure message="violation"/>', tier: 0 | 1 | 2 = 1) =>
  normalizeJunit(
    Buffer.from(
      `<testsuite><testcase classname="ArchitectureTest" name="layers">${status}</testcase></testsuite>`,
    ),
    { toolName: 'archunit', toolVersion: '1.0', tier },
    [],
  );
const input = () => ({ scope, complete: true, reports: [{ ...scope, evidence: report() }], rule });

describe('ArchUnit evidence assessment', () => {
  it('recognizes the exact failing rule in a head-bound Tier 1 or 2 report', () => {
    expect(assessArchUnitEvidence(input())).toMatchObject({
      evidenceLevel: 'test_reproduced',
      state: 'matched',
    });
    expect(
      assessArchUnitEvidence({
        ...input(),
        reports: [{ ...scope, evidence: report('<failure/>', 2) }],
      }).state,
    ).toBe('matched');
  });

  it('does not promote a different, passing, skipped, or errored test', () => {
    expect(
      assessArchUnitEvidence({ ...input(), rule: { ...rule, name: 'other' } }).evidenceLevel,
    ).toBeNull();
    for (const outcome of ['', '<skipped/>', '<error/>']) {
      expect(
        assessArchUnitEvidence({ ...input(), reports: [{ ...scope, evidence: report(outcome) }] })
          .evidenceLevel,
      ).toBeNull();
    }
  });

  it('refuses mismatched tenant scope, incomplete snapshots and Tier 0', () => {
    for (const field of ['installationId', 'repositoryId', 'headSha'] as const) {
      const changed = { ...scope, [field]: field === 'headSha' ? 'b'.repeat(40) : 3 };
      expect(() =>
        assessArchUnitEvidence({ ...input(), reports: [{ ...changed, evidence: report() }] }),
      ).toThrow();
    }
    expect(assessArchUnitEvidence({ ...input(), complete: false }).state).toBe('unknown');
    expect(() =>
      assessArchUnitEvidence({
        ...input(),
        reports: [{ ...scope, evidence: report('<failure/>', 0) }],
      }),
    ).toThrow();
  });

  it('distinguishes no CI reports from an incomplete snapshot', () => {
    const absent = assessArchUnitEvidence({ ...input(), reports: [] });
    expect(absent.state).toBe('absent');
    expect(absent.message).toMatch(/no.*ci evidence/i);
    expect(assessArchUnitEvidence({ ...input(), complete: false, reports: [] }).state).toBe(
      'unknown',
    );
  });

  it('does not choose an ambiguous duplicate test identity', () => {
    const evidence = normalizeJunit(
      Buffer.from(
        '<testsuite><testcase classname="ArchitectureTest" name="layers"><failure/></testcase><testcase classname="ArchitectureTest" name="layers"/></testsuite>',
      ),
      { toolName: 'archunit', toolVersion: '1', tier: 1 },
      [],
    );
    expect(
      assessArchUnitEvidence({ ...input(), reports: [{ ...scope, evidence }] }).evidenceLevel,
    ).toBeNull();
  });
});
