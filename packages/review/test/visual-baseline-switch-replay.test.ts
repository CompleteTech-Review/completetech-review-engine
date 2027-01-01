import { describe, expect, it } from 'vitest';
import {
  assessVisualDiffArtifactPairs,
  type VisualDiffArtifact,
  type VisualDiffObservation,
} from '../src/visual-diff-artifact-pairs.js';
import type { VisualSnapshotVariant } from '../src/visual-snapshot-matrix.js';

const headSha = 'a'.repeat(40);
const oldHeadSha = 'b'.repeat(40);
const switched: VisualSnapshotVariant = {
  story: 'Button/default',
  viewport: 'desktop',
  theme: 'light',
  browser: 'chromium',
};
const sibling: VisualSnapshotVariant = { ...switched, viewport: 'mobile' };
const sharedFingerprint = 'visual-shared';
const switchedFingerprint = 'visual-desktop-only';
const findings = [sharedFingerprint, switchedFingerprint].map((fingerprint) => ({
  headSha,
  fingerprint,
  evidenceLevel: 'static_tool' as const,
}));

const artifact = (
  artifactId: string,
  variant: VisualSnapshotVariant,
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
  findingFingerprints: [sharedFingerprint],
  ...overrides,
});

const makeAssessment = (args: {
  artifacts: readonly VisualDiffArtifact[];
  selections: readonly { artifactId: string; variant: VisualSnapshotVariant }[];
  observations: readonly VisualDiffObservation[];
  expected?: readonly VisualSnapshotVariant[];
}) =>
  assessVisualDiffArtifactPairs({
    currentHeadSha: headSha,
    expected: args.expected ?? [switched, sibling],
    artifacts: args.artifacts,
    baselineSelections: args.selections.map(({ artifactId, variant }) => ({
      ...variant,
      artifactId,
    })),
    observations: args.observations,
    findings,
  });

describe('VisualGuard baseline switch replay', () => {
  it('replays one head with a switched baseline and preserves the sibling comparison', () => {
    const artifacts = [
      artifact('desktop-base-old', switched),
      artifact('desktop-base-new', switched),
      artifact('desktop-head', switched, headSha),
      artifact('mobile-base', sibling),
      artifact('mobile-head', sibling, headSha),
    ];
    const siblingFailure = observation('mobile-base', 'mobile-head', {
      findingFingerprints: [sharedFingerprint],
    });
    const first = makeAssessment({
      artifacts,
      selections: [
        { variant: switched, artifactId: 'desktop-base-old' },
        { variant: sibling, artifactId: 'mobile-base' },
      ],
      observations: [
        observation('desktop-base-old', 'desktop-head', {
          findingFingerprints: [sharedFingerprint, switchedFingerprint],
        }),
        siblingFailure,
      ],
    });
    const second = makeAssessment({
      artifacts,
      selections: [
        { variant: switched, artifactId: 'desktop-base-new' },
        { variant: sibling, artifactId: 'mobile-base' },
      ],
      observations: [
        observation('desktop-base-new', 'desktop-head', {
          status: 'passed',
          findingFingerprints: [],
        }),
        siblingFailure,
      ],
    });

    expect(first.variants.map(({ status }) => status)).toEqual(['failed', 'failed']);
    expect(first.complete).toBe(true);
    expect(first.evidence.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'test_reproduced',
      'test_reproduced',
    ]);
    expect(second.variants.map(({ status }) => status)).toEqual(['passed', 'failed']);
    expect(second.complete).toBe(true);
    expect(second.evidence.availability).toBe('available');
    expect(second.evidence.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'test_reproduced',
      'static_tool',
    ]);
    expect(second.evidence.findings[0]?.card).toContain('reproduces');
    expect(second.evidence.findings[1]?.card).toContain('No matching');

    const noNewDesktopComparison = makeAssessment({
      artifacts,
      selections: [
        { variant: switched, artifactId: 'desktop-base-new' },
        { variant: sibling, artifactId: 'mobile-base' },
      ],
      observations: [siblingFailure],
    });
    expect(noNewDesktopComparison.variants.map(({ status }) => status)).toEqual([
      'missing',
      'failed',
    ]);
    expect(noNewDesktopComparison.complete).toBe(false);
    expect(
      noNewDesktopComparison.evidence.findings.map(({ evidenceLevel }) => evidenceLevel),
    ).toEqual(['test_reproduced', 'static_tool']);

    const reordered = makeAssessment({
      artifacts: [...artifacts].reverse(),
      selections: [
        { variant: sibling, artifactId: 'mobile-base' },
        { variant: switched, artifactId: 'desktop-base-new' },
      ],
      observations: [
        siblingFailure,
        observation('desktop-base-new', 'desktop-head', {
          status: 'passed',
          findingFingerprints: [],
        }),
      ],
    });
    expect(reordered).toEqual(second);
  });

  it('accepts an exact failed pair without fingerprint support', () => {
    const result = makeAssessment({
      artifacts: [artifact('base', switched), artifact('head', switched, headSha)],
      selections: [{ variant: switched, artifactId: 'base' }],
      observations: [observation('base', 'head', { findingFingerprints: [] })],
      expected: [switched],
    });
    expect(result.variants[0]).toMatchObject({ status: 'failed', baseline: 'verified' });
    expect(result.complete).toBe(true);
    expect(result.evidence.availability).toBe('available');
    expect(result.evidence.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'static_tool',
      'static_tool',
    ]);
  });

  it('rejects reversed and stale pairs and reports conflicting admitted outcomes', () => {
    const artifacts = [
      artifact('base', switched),
      artifact('head', switched, headSha),
      artifact('stale-head', switched, oldHeadSha),
    ];
    const shared = observation('base', 'head');
    const reversed = makeAssessment({
      artifacts,
      selections: [{ variant: switched, artifactId: 'base' }],
      observations: [observation('head', 'base')],
      expected: [switched],
    });
    const stale = makeAssessment({
      artifacts,
      selections: [{ variant: switched, artifactId: 'base' }],
      observations: [observation('base', 'stale-head')],
      expected: [switched],
    });
    const conflicting = makeAssessment({
      artifacts,
      selections: [{ variant: switched, artifactId: 'base' }],
      observations: [
        shared,
        observation('base', 'head', { status: 'passed', findingFingerprints: [] }),
      ],
      expected: [switched],
    });

    expect(reversed.variants[0]?.status).toBe('missing');
    expect(reversed.complete).toBe(false);
    expect(stale.variants[0]?.status).toBe('stale');
    expect(stale.complete).toBe(false);
    expect(conflicting.variants[0]?.status).toBe('conflict');
    expect(conflicting.complete).toBe(false);
    expect(conflicting.evidence.availability).toBe('unknown');
    expect(
      conflicting.evidence.findings.every(({ evidenceLevel }) => evidenceLevel === 'static_tool'),
    ).toBe(true);
  });
});
