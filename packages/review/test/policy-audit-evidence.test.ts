import { describe, expect, it } from 'vitest';
import {
  assessPolicyAuditEvidence,
  assessPolicyAuditSnapshot,
} from '../src/policy-audit-evidence.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'model_inferred' };
const item = {
  ...scope,
  findingId: finding.id,
  kind: 'ci-sbom-report',
  tier: 1,
  outcome: 'reproduced',
  source: 'test',
  evidenceLevel: 'test_reproduced',
  evidenceRef: 'report-1',
};
const assess = (evidence: unknown[], complete = true, additionalCiEvidenceAvailable = false) =>
  assessPolicyAuditEvidence({ scope, finding, evidence, complete, additionalCiEvidenceAvailable });

describe('PolicyAudit CI evidence', () => {
  it('accepts both report kinds and promotes only matching reproduced results', () => {
    for (const kind of ['ci-sbom-report', 'ci-license-report']) {
      expect(assess([{ ...item, kind }])).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['report-1'],
      });
      expect(
        assess([{ ...item, kind, tier: 2, source: 'runtime', evidenceLevel: 'runtime_verified' }])
          .evidenceLevel,
      ).toBe('runtime_verified');
    }
    for (const change of [
      { findingId: 'other' },
      { outcome: 'passed' },
      { outcome: 'inconclusive' },
    ])
      expect(assess([{ ...item, ...change }])).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    expect(
      assess([
        item,
        item,
        { ...item, source: 'runtime', evidenceLevel: 'runtime_verified', evidenceRef: 'report-2' },
      ]),
    ).toMatchObject({ evidenceLevel: 'runtime_verified', evidenceRefs: ['report-1', 'report-2'] });
  });
  it('rejects mixed scopes, invalid levels and malformed records', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { tier: 0 },
      { kind: 'other' },
      { source: 'test', evidenceLevel: 'runtime_verified' },
      { source: 'static_tool', evidenceLevel: 'test_reproduced' },
      { evidenceRef: ' ' },
    ])
      expect(() => assess([{ ...item, ...change }])).toThrow();
    expect(() =>
      assessPolicyAuditEvidence({
        scope,
        finding: { ...finding, headSha: 'b'.repeat(40) },
        evidence: [],
        complete: true,
        additionalCiEvidenceAvailable: false,
      }),
    ).toThrow();
    expect(() =>
      assessPolicyAuditEvidence({
        scope,
        finding: { ...finding, evidenceLevel: 'runtime_verified' },
        evidence: [],
        complete: true,
        additionalCiEvidenceAvailable: false,
      }),
    ).toThrow();
  });
  it('reports trusted static or unassociated CI evidence without promoting a finding', () => {
    for (const complete of [true, false]) {
      // The caller independently observes a static report or an unassociated report.
      const result = assess([], complete, true);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.evidenceRefs).toEqual([]);
      expect(result.card).toContain('CI evidence is available, but none reproduces');
      expect(result.summary).toBe(result.card);
      if (!complete) expect(result.card).toContain('incomplete');
    }
  });
  it('does not let review-wide availability promote passed or inconclusive evidence', () => {
    for (const outcome of ['passed', 'inconclusive']) {
      expect(assess([{ ...item, outcome }], true, true)).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
  });
  it('keeps opaque SBOM and license references exact while deduplicating exact repeats', () => {
    for (const kind of ['ci-sbom-report', 'ci-license-report']) {
      const refs = [' report ', 'report', ' report ', 'report'];
      expect(
        assess(refs.map((evidenceRef) => ({ ...item, kind, evidenceRef }))).evidenceRefs,
      ).toEqual([' report ', 'report']);
      expect(() => assess([{ ...item, kind, evidenceRef: 'x'.repeat(201) }])).toThrow();
      for (const evidenceRef of ['', ' ', '\t\n', '\u00a0'])
        expect(() => assess([{ ...item, kind, evidenceRef }])).toThrow();
      expect(assess([{ ...item, kind, evidenceRef: 'x'.repeat(200) }]).evidenceRefs).toEqual([
        'x'.repeat(200),
      ]);
    }
  });
  it('reports absence, uncertainty, and unrelated evidence in both outputs', () => {
    for (const [items, complete, text] of [
      [[], true, 'No CI evidence'],
      [[], false, 'unknown'],
      [[{ ...item, findingId: 'other' }], true, 'none reproduces'],
      [[item], true, 'Matching CI evidence'],
    ] as const) {
      const result = assess([...items], complete);
      expect(result.card).toContain(text);
      expect(result.summary).toContain(text);
      if (!complete) expect(result.card).toContain('incomplete');
    }
    expect(
      assessPolicyAuditEvidence({
        scope,
        finding: { ...finding, evidenceLevel: 'static_tool' },
        evidence: [],
        complete: true,
        additionalCiEvidenceAvailable: false,
      }).evidenceLevel,
    ).toBe('static_tool');
  });
});

describe('opaque finding identity validation', () => {
  const evaluate = (id: string, findingId: string) =>
    assessPolicyAuditEvidence({
      scope,
      finding: { ...finding, id },
      evidence: [{ ...item, findingId }],
      complete: true,
      additionalCiEvidenceAvailable: false,
    });

  it('rejects matching and one-sided blank identifiers', () => {
    for (const blank of ['', ' ', '\t\n', '\u00a0']) {
      expect(() => evaluate(blank, blank)).toThrow();
      expect(() => evaluate(blank, 'valid')).toThrow();
      expect(() => evaluate('valid', blank)).toThrow();
    }
  });

  it('compares valid padded identities exactly and accepts a current-head match', () => {
    for (const [id, findingId] of [
      ['id', ' id'],
      ['id ', 'id'],
      [' id', 'id '],
    ] as const) {
      expect(evaluate(id, findingId)).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
    expect(evaluate(' id ', ' id ')).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['report-1'],
    });
  });
});

it('validates snapshot finding and evidence identities even with no findings', () => {
  const snapshot = {
    scope,
    findings: [finding],
    evidence: [item],
    complete: true,
    additionalCiEvidenceAvailable: false,
  };
  expect(() =>
    assessPolicyAuditSnapshot({ ...snapshot, findings: [{ ...finding, id: ' ' }] }),
  ).toThrow();
  expect(() =>
    assessPolicyAuditSnapshot({
      ...snapshot,
      findings: [],
      evidence: [{ ...item, findingId: ' ' }],
    }),
  ).toThrow();
  expect(assessPolicyAuditSnapshot(snapshot).findings[0]).toMatchObject({
    id: finding.id,
    evidenceLevel: 'test_reproduced',
  });
});
