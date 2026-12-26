import { describe, expect, it } from 'vitest';
import { projectVisualGuardEvidence } from '../src/visualguard-evidence.js';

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
