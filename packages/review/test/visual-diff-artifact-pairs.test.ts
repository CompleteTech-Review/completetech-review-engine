import { describe, expect, it } from 'vitest';
import {
  assessVisualDiffArtifactPairs,
  type VisualDiffArtifact,
  type VisualDiffObservation,
} from '../src/visual-diff-artifact-pairs.js';
import type { VisualSnapshotVariant } from '../src/visual-snapshot-matrix.js';

const headSha = 'a'.repeat(40);
const oldHeadSha = 'b'.repeat(40);
const base: VisualSnapshotVariant = {
  story: 'Button/default',
  viewport: 'desktop',
  theme: 'light',
  browser: 'chromium',
};
const artifact = (
  artifactId: string,
  variant: VisualSnapshotVariant = base,
  artifactHead = oldHeadSha,
): VisualDiffArtifact => ({ ...variant, artifactId, headSha: artifactHead });
const observation = (
  baselineArtifactId: string,
  candidateArtifactId: string,
  overrides: Partial<VisualDiffObservation> = {},
): VisualDiffObservation => ({
  baselineArtifactId,
  candidateArtifactId,
  status: 'failed',
  findingFingerprints: ['visual-button'],
  ...overrides,
});
const finding = { headSha, fingerprint: 'visual-button', evidenceLevel: 'static_tool' as const };
const assess = (args: {
  expected?: readonly VisualSnapshotVariant[];
  artifacts?: readonly VisualDiffArtifact[];
  selections?: readonly { artifactId: string }[];
  observations?: readonly VisualDiffObservation[];
}) =>
  assessVisualDiffArtifactPairs({
    currentHeadSha: headSha,
    expected: args.expected ?? [base],
    artifacts: args.artifacts ?? [artifact('baseline'), artifact('candidate', base, headSha)],
    baselineSelections: (args.selections ?? [{ artifactId: 'baseline' }]).map((selection) => ({
      ...base,
      ...selection,
    })),
    observations: args.observations ?? [observation('baseline', 'candidate')],
    findings: [finding],
  });

describe('VisualGuard diff artifact pair binding', () => {
  it('admits an exact selected baseline and current-head candidate pair', () => {
    const result = assess({});
    expect(result.variants[0]).toMatchObject({ status: 'failed', baseline: 'verified' });
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('rejects reversed pairs and comparisons against an unselected baseline', () => {
    const result = assess({
      artifacts: [artifact('baseline'), artifact('candidate', base, headSha), artifact('other')],
      selections: [{ artifactId: 'baseline' }],
      observations: [observation('candidate', 'baseline'), observation('other', 'candidate')],
    });
    expect(result.variants[0]?.status).toBe('missing');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('keeps a shared story with multiple viewports bound to separate baselines and pairs', () => {
    const mobile = { ...base, viewport: 'mobile' };
    const result = assess({
      expected: [base, mobile],
      artifacts: [
        artifact('desktop-base'),
        artifact('desktop-current', base, headSha),
        artifact('mobile-base', mobile),
        artifact('mobile-current', mobile, headSha),
      ],
      selections: [{ artifactId: 'desktop-base' }, { ...mobile, artifactId: 'mobile-base' }],
      observations: [
        observation('desktop-base', 'desktop-current', {
          status: 'passed',
          findingFingerprints: [],
        }),
        observation('mobile-base', 'mobile-current', { findingFingerprints: [] }),
      ],
    });
    expect(result.variants.map(({ status }) => status)).toEqual(['passed', 'failed']);
    expect(result.complete).toBe(true);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('does not admit a stale candidate even when its comparison failed', () => {
    const result = assess({
      artifacts: [artifact('baseline'), artifact('candidate', base, oldHeadSha)],
    });
    expect(result.variants[0]?.status).toBe('stale');
    expect(result.evidence.availability).toBe('unknown');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('marks duplicate conflicting observations as incomplete without promoting findings', () => {
    const result = assess({
      observations: [
        observation('baseline', 'candidate'),
        observation('baseline', 'candidate', { status: 'passed', findingFingerprints: [] }),
      ],
    });
    expect(result.variants[0]?.status).toBe('conflict');
    expect(result.complete).toBe(false);
    expect(result.evidence.availability).toBe('unknown');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('allows an exact failed pair without a fingerprint association to establish coverage only', () => {
    const result = assess({
      observations: [observation('baseline', 'candidate', { findingFingerprints: [] })],
    });
    expect(result.variants[0]).toMatchObject({ status: 'failed', baseline: 'verified' });
    expect(result.evidence.availability).toBe('available');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('does not admit a baseline selected for a different variant', () => {
    const mobile = { ...base, viewport: 'mobile' };
    const result = assess({
      artifacts: [artifact('baseline', mobile), artifact('candidate', base, headSha)],
      selections: [{ artifactId: 'baseline' }],
    });
    expect(result.variants[0]?.status).toBe('missing');
  });
});
