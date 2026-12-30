import { describe, expect, it } from 'vitest';
import {
  evaluateCargoSemverEvidence,
  type CargoSemverObservation,
  type CargoSemverReport,
} from '../src/cargo-semver-evidence.js';

const scope = { installationId: 4, repositoryId: 9, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  evidenceLevel: 'model_inferred' as const,
  crateName: 'widget',
  crateVersion: '2.0.0',
  publicItem: 'widget::Client::connect',
};
const observation = (
  outcome: 'breaking' | 'compatible' | 'inconclusive' = 'breaking',
): CargoSemverObservation => ({
  crateName: 'widget',
  crateVersion: '2.0.0',
  publicItem: 'widget::Client::connect',
  outcome,
});
const report = (value = observation()): CargoSemverReport => ({
  ...scope,
  execution: {
    ...scope,
    tier: 1,
    tool: 'cargo-semver-checks',
    executionId: 'run-1',
    crateName: 'widget',
    baselineVersion: '1.9.0',
    candidateVersion: '2.0.0',
  },
  observations: [value],
});
const evaluate = (options: Partial<Parameters<typeof evaluateCargoSemverEvidence>[0]> = {}) =>
  evaluateCargoSemverEvidence({
    scope,
    complete: true,
    reports: [report()],
    findings: [finding],
    authorizedLinks: [{ findingId: finding.id, reportIndex: 0, observationIndex: 0 }],
    ...options,
  });

describe('Cargo semver evidence', () => {
  it('matches exact crate, version and public item identities through an authorized link', () => {
    expect(evaluate().findings[0]).toEqual({
      evidenceLevel: 'model_inferred',
      status: 'matching_failure',
      matches: [{ reportIndex: 0, observationIndex: 0 }],
    });
  });

  it('requires independent test reproduction before promoting a finding', () => {
    expect(evaluate().findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(
      evaluate({ independentlyReproducedFindingIds: [finding.id] }).findings[0]?.evidenceLevel,
    ).toBe('test_reproduced');
    expect(
      evaluate({
        independentlyReproducedFindingIds: [finding.id],
        findings: [{ ...finding, evidenceLevel: 'runtime_verified' }],
      }).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('does not promote a finding from an incomplete snapshot', () => {
    const result = evaluate({
      complete: false,
      independentlyReproducedFindingIds: [finding.id],
    });
    expect(result.findings[0]).toEqual({
      evidenceLevel: 'model_inferred',
      status: 'incomplete',
      matches: [{ reportIndex: 0, observationIndex: 0 }],
    });
  });

  it('classifies passing and unrelated checks without promotion', () => {
    const passed = report(observation('compatible'));
    const other = report({ ...observation('breaking'), publicItem: 'widget::Client::close' });
    const result = evaluate({
      reports: [passed, other],
      authorizedLinks: [
        { findingId: finding.id, reportIndex: 0, observationIndex: 0 },
        { findingId: finding.id, reportIndex: 1, observationIndex: 0 },
      ],
    });
    expect(result.findings[0]).toEqual({
      evidenceLevel: 'model_inferred',
      status: 'passing_check',
      matches: [],
    });
    expect(result.card).toContain('passed');
  });

  it('classifies duplicate compatible links as passing checks', () => {
    const result = evaluate({
      reports: [report(observation('compatible')), report(observation('compatible'))],
      authorizedLinks: [
        { findingId: finding.id, reportIndex: 0, observationIndex: 0 },
        { findingId: finding.id, reportIndex: 1, observationIndex: 0 },
      ],
    });
    expect(result.findings[0]?.status).toBe('passing_check');
    expect(result.card).toContain('passed');
  });

  it('classifies linked inconclusive observations as ambiguous', () => {
    const result = evaluate({ reports: [report(observation('inconclusive'))] });
    expect(result.findings[0]?.status).toBe('ambiguous');
    expect(result.card).toContain('ambiguous');
  });

  it('shows duplicate and conflicting linked failures as ambiguous in the card and summary', () => {
    const passing = report(observation('compatible'));
    const duplicate = evaluate({
      reports: [report(), report()],
      authorizedLinks: [
        { findingId: finding.id, reportIndex: 0, observationIndex: 0 },
        { findingId: finding.id, reportIndex: 1, observationIndex: 0 },
      ],
    });
    expect(duplicate.findings[0]?.status).toBe('ambiguous');
    expect(duplicate.card).toBe(
      'Linked Cargo semver results are ambiguous; no unique match was made.',
    );
    expect(duplicate.summary).toBe(duplicate.card);
    const result = evaluate({
      reports: [report(), passing],
      authorizedLinks: [
        { findingId: finding.id, reportIndex: 0, observationIndex: 0 },
        { findingId: finding.id, reportIndex: 1, observationIndex: 0 },
      ],
    });
    expect(result.findings[0]?.status).toBe('ambiguous');
    expect(result.findings[0]?.matches).toEqual([]);
    expect(result.card).toBe(
      'Linked Cargo semver results are ambiguous; no unique match was made.',
    );
    expect(result.summary).toBe(result.card);
    expect(() =>
      evaluate({
        authorizedLinks: [
          { findingId: finding.id, reportIndex: 0, observationIndex: 0 },
          { findingId: finding.id, reportIndex: 0, observationIndex: 0 },
        ],
      }),
    ).toThrow('invalid_input');
  });

  it('reports ambiguity when another finding has a passing linked check', () => {
    const otherFinding = {
      ...finding,
      id: 'finding-2',
      publicItem: 'widget::Client::close',
    };
    const otherObservation = {
      ...observation('compatible'),
      publicItem: otherFinding.publicItem,
    };
    const result = evaluate({
      reports: [report(), report(), report(otherObservation)],
      findings: [finding, otherFinding],
      authorizedLinks: [
        { findingId: finding.id, reportIndex: 0, observationIndex: 0 },
        { findingId: finding.id, reportIndex: 1, observationIndex: 0 },
        { findingId: otherFinding.id, reportIndex: 2, observationIndex: 0 },
      ],
    });

    expect(result.findings.map((item) => item.status)).toEqual(['ambiguous', 'passing_check']);
    expect(result.card).toContain('ambiguous');
    expect(result.card).not.toContain('checks passed');
    expect(result.summary).toBe(result.card);
  });

  it('rejects mixed installations, repositories, heads, execution bindings and crate versions', () => {
    for (const key of ['installationId', 'repositoryId', 'headSha'] as const) {
      expect(() =>
        evaluate({ reports: [{ ...report(), [key]: key === 'headSha' ? 'b'.repeat(40) : 88 }] }),
      ).toThrow('invalid_provenance');
    }
    expect(() =>
      evaluate({
        reports: [{ ...report(), execution: { ...report().execution, repositoryId: 88 } }],
      }),
    ).toThrow('invalid_provenance');
    expect(() =>
      evaluate({ reports: [report({ ...observation(), crateVersion: '1.9.0' })] }),
    ).toThrow('invalid_provenance');
    expect(() =>
      evaluate({ reports: [report()], findings: [{ ...finding, crateVersion: '1.9.0' }] }),
    ).not.toThrow();
    expect(
      evaluate({ findings: [{ ...finding, crateVersion: '1.9.0' }] }).findings[0]?.status,
    ).toBe('unrelated_checks');
  });

  it('distinguishes incomplete snapshots and absence in both display strings', () => {
    const incomplete = evaluate({ complete: false });
    expect(incomplete.findings[0]?.status).toBe('incomplete');
    expect(incomplete.card).toContain('incomplete');
    expect(incomplete.summary).toBe(incomplete.card);
    const absent = evaluate({ reports: [], authorizedLinks: [] });
    expect(absent.findings[0]?.status).toBe('absent');
    expect(absent.card).toBe('No Cargo semver evidence is available.');
    expect(absent.summary).toBe(absent.card);
  });

  it('ignores report text that claims test reproduction', () => {
    const claimed = report({
      ...observation(),
      reportText: 'This proves the runtime test_reproduced.',
    });
    expect(evaluate({ reports: [claimed] }).findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(evaluate({ reports: [claimed] }).card).toContain(
      'static checks do not establish runtime reproduction',
    );
  });

  it('enforces bounded normalized input and tier 1 execution', () => {
    expect(() =>
      evaluate({ reports: [{ ...report(), execution: { ...report().execution, tier: 2 as 1 } }] }),
    ).toThrow('invalid_provenance');
    expect(() =>
      evaluate({ reports: [report({ ...observation(), publicItem: 'x'.repeat(513) })] }),
    ).toThrow('invalid_input');
    expect(() =>
      evaluate({ reports: [report({ ...observation(), reportText: 'x'.repeat(4097) })] }),
    ).toThrow('invalid_input');
  });
});
