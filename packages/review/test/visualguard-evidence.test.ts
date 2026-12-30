import { describe, expect, it } from 'vitest';
import {
  assessVisualGuardEvidence,
  projectVisualGuardEvidence,
} from '../src/visualguard-evidence.js';

const headSha = 'a'.repeat(40);
const finding = { fingerprint: 'visual-1', headSha, evidenceLevel: 'static_tool' as const };
const evidence = {
  headSha,
  fingerprint: 'visual-1',
  ciOrigin: true,
  tier: 1 as const,
  source: 'test' as const,
  evidenceLevel: 'test_reproduced' as const,
  outcome: 'reproduced' as const,
};

describe('VisualGuard evidence projection', () => {
  it('raises a matching finding only for reproduced test or runtime evidence', () => {
    expect(projectVisualGuardEvidence(finding, [evidence]).evidenceLevel).toBe('test_reproduced');
    expect(
      projectVisualGuardEvidence(finding, [
        { ...evidence, tier: 2, source: 'runtime', evidenceLevel: 'runtime_verified' },
      ]).evidenceLevel,
    ).toBe('runtime_verified');
    expect(
      projectVisualGuardEvidence({ ...finding, evidenceLevel: 'runtime_verified' }, [evidence])
        .evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('ignores evidence for another head or finding, tier zero, and non-reproductions', () => {
    for (const other of [
      { ...evidence, headSha: 'b'.repeat(40) },
      { ...evidence, fingerprint: 'visual-2' },
      { ...evidence, tier: 0 },
      { ...evidence, outcome: 'passed' },
      { ...evidence, source: 'static_tool', evidenceLevel: 'static_tool' },
      { ...evidence, source: 'test', evidenceLevel: 'runtime_verified' },
    ]) {
      const result = projectVisualGuardEvidence(finding, [other]);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.card).toContain('No matching CI evidence');
      expect(result.summary).toContain('No matching CI evidence');
    }
  });

  it('requires verified CI origin even for a reproduced Tier 2 preview', () => {
    const runtime = { ...evidence, tier: 2, source: 'runtime', evidenceLevel: 'runtime_verified' };
    const ci = projectVisualGuardEvidence(finding, [runtime]);
    expect(ci.evidenceLevel).toBe('runtime_verified');
    expect(ci.card).toBe('Matching CI evidence reproduces this finding.');
    expect(ci.summary).toBe(ci.card);

    const preview = projectVisualGuardEvidence(finding, [{ ...runtime, ciOrigin: false }]);
    expect(preview.evidenceLevel).toBe('static_tool');
    expect(preview.card).toBe('No matching CI evidence for this finding.');
    expect(preview.summary).toBe(preview.card);
  });

  it('reports missing evidence plainly and leaves inputs unchanged', () => {
    const original = structuredClone(finding);
    const result = projectVisualGuardEvidence(finding, []);
    expect(result.card).toContain('No matching CI evidence');
    expect(result.summary).toContain('No matching CI evidence');
    expect(finding).toEqual(original);
  });

  it('does not allow malformed head or fingerprint to match', () => {
    expect(() => projectVisualGuardEvidence({ ...finding, headSha: 'x' }, [])).toThrow();
    expect(() => projectVisualGuardEvidence({ ...finding, fingerprint: '' }, [])).toThrow();
  });
});

describe('VisualGuard review-level evidence assessment', () => {
  it('returns a review summary for zero findings across complete and incomplete discovery', () => {
    const absent = assessVisualGuardEvidence([], {
      currentHeadSha: headSha,
      complete: true,
      evidence: [],
    });
    expect(absent.availability).toBe('absent');
    expect(absent.findings).toEqual([]);
    expect(absent.card).toBe('No current CI visual evidence is available for this review.');
    expect(absent.summary).toBe(absent.card);

    const unknown = assessVisualGuardEvidence([], {
      currentHeadSha: headSha,
      complete: false,
      evidence: [],
    });
    expect(unknown.availability).toBe('unknown');
    expect(unknown.findings).toEqual([]);
    expect(unknown.card).toBe(
      'Current CI visual evidence availability is unknown because discovery is incomplete.',
    );
    expect(unknown.summary).toBe(unknown.card);

    const available = assessVisualGuardEvidence([], {
      currentHeadSha: headSha,
      complete: true,
      evidence: [{ ...evidence, outcome: 'passed' }],
    });
    expect(available.availability).toBe('available');
    expect(available.findings).toEqual([]);
    expect(available.card).toBe(
      'Current CI visual evidence is available, but none reproduces a finding.',
    );
    expect(available.summary).toBe(available.card);
  });

  it('establishes availability for a passing current CI result without promoting findings', () => {
    const result = assessVisualGuardEvidence([finding], {
      currentHeadSha: headSha,
      complete: true,
      evidence: [{ ...evidence, outcome: 'passed' }],
    });
    expect(result.availability).toBe('available');
    expect(result.card).toBe(
      'Current CI visual evidence is available, but none reproduces a finding.',
    );
    expect(result.summary).toBe(result.card);
    expect(result.findings).toEqual([
      {
        evidenceLevel: 'static_tool',
        card: 'No matching CI evidence for this finding.',
        summary: 'No matching CI evidence for this finding.',
      },
    ]);
  });

  it('ignores stale screenshots for both availability and promotion', () => {
    const stale = { ...evidence, headSha: 'b'.repeat(40) };
    const completeResult = assessVisualGuardEvidence([finding], {
      currentHeadSha: headSha,
      complete: true,
      evidence: [stale],
    });
    expect(completeResult.availability).toBe('absent');
    expect(completeResult.card).toBe('No current CI visual evidence is available for this review.');
    expect(completeResult.findings[0]?.evidenceLevel).toBe('static_tool');

    const incompleteResult = assessVisualGuardEvidence([finding], {
      currentHeadSha: headSha,
      complete: false,
      evidence: [stale],
    });
    expect(incompleteResult.availability).toBe('unknown');
    expect(incompleteResult.card).toBe(
      'Current CI visual evidence availability is unknown because discovery is incomplete.',
    );
    expect(incompleteResult.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('reports unrelated current CI results as available without promoting findings', () => {
    const unrelated = { ...evidence, fingerprint: 'visual-other' };
    const result = assessVisualGuardEvidence([finding], {
      currentHeadSha: headSha,
      complete: true,
      evidence: [unrelated],
    });
    expect(result.availability).toBe('available');
    expect(result.card).toBe(
      'Current CI visual evidence is available, but none reproduces a finding.',
    );
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.findings[0]?.card).toBe('No matching CI evidence for this finding.');
  });

  it('projects multiple findings individually and preserves stronger existing levels', () => {
    const findings = [
      finding,
      { fingerprint: 'visual-2', headSha, evidenceLevel: 'model_inferred' as const },
      { fingerprint: 'visual-3', headSha, evidenceLevel: 'runtime_verified' as const },
    ];
    const items = [evidence, { ...evidence, fingerprint: 'visual-3' }];
    const originalFindings = structuredClone(findings);
    const originalItems = structuredClone(items);

    const result = assessVisualGuardEvidence(findings, {
      currentHeadSha: headSha,
      complete: false,
      evidence: items,
    });
    expect(result.availability).toBe('available');
    expect(result.card).toBe(
      'Current CI visual evidence is available and reproduces one or more findings. Discovery is incomplete.',
    );
    expect(result.summary).toBe(result.card);
    expect(result.findings).toEqual([
      {
        evidenceLevel: 'test_reproduced',
        card: 'Matching CI evidence reproduces this finding.',
        summary: 'Matching CI evidence reproduces this finding.',
      },
      {
        evidenceLevel: 'model_inferred',
        card: 'No matching CI evidence for this finding.',
        summary: 'No matching CI evidence for this finding.',
      },
      {
        evidenceLevel: 'runtime_verified',
        card: 'Matching CI evidence reproduces this finding.',
        summary: 'Matching CI evidence reproduces this finding.',
      },
    ]);
    expect(findings).toEqual(originalFindings);
    expect(items).toEqual(originalItems);
  });

  it('ignores missing CI origin, tier zero, and non-qualifying entries for availability', () => {
    const nonQualifying = [
      {
        ...evidence,
        ciOrigin: false,
        tier: 2,
        source: 'runtime',
        evidenceLevel: 'runtime_verified',
      },
      { ...evidence, tier: 0 },
      { ...evidence, source: 'static_tool', evidenceLevel: 'static_tool' },
      { ...evidence, source: 'test', evidenceLevel: 'runtime_verified' },
      { ...evidence, outcome: 'inconclusive' },
    ];
    const result = assessVisualGuardEvidence([finding], {
      currentHeadSha: headSha,
      complete: true,
      evidence: nonQualifying,
    });
    expect(result.availability).toBe('absent');
    expect(result.card).toBe('No current CI visual evidence is available for this review.');
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('rejects malformed current head, mismatched finding heads, and non-boolean completeness', () => {
    expect(() =>
      assessVisualGuardEvidence([], { currentHeadSha: 'x', complete: true, evidence: [] }),
    ).toThrow('Invalid VisualGuard current head SHA');

    expect(() =>
      assessVisualGuardEvidence([{ ...finding, headSha: 'b'.repeat(40) }], {
        currentHeadSha: headSha,
        complete: true,
        evidence: [],
      }),
    ).toThrow('VisualGuard finding head SHA mismatch');

    expect(() =>
      assessVisualGuardEvidence([], {
        currentHeadSha: headSha,
        complete: undefined as unknown as boolean,
        evidence: [],
      }),
    ).toThrow('VisualGuard evidence completeness must be explicit');
  });
});
