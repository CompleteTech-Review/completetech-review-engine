import { describe, expect, it } from 'vitest';
import { assessVisualDiffArtifactPairs } from '../src/visual-diff-artifact-pairs.js';
import {
  assessVisualDiffFinalAttempts,
  type VisualDiffAttemptObservation,
  type VisualDiffVariantAttemptInventory,
} from '../src/visual-diff-final-attempts.js';
import type { VisualDiffArtifact } from '../src/visual-diff-artifact-pairs.js';
import type { VisualSnapshotVariant } from '../src/visual-snapshot-matrix.js';

const headSha = 'a'.repeat(40);
const oldHeadSha = 'b'.repeat(40);
const base: VisualSnapshotVariant = {
  story: 'Button/default',
  viewport: 'desktop',
  theme: 'light',
  browser: 'chromium',
};
const mobile: VisualSnapshotVariant = {
  ...base,
  viewport: 'mobile',
};
const artifact = (
  artifactId: string,
  variant: VisualSnapshotVariant = base,
  artifactHead = oldHeadSha,
): VisualDiffArtifact => ({ ...variant, artifactId, headSha: artifactHead });
const attempt = (
  attemptId: string,
  attemptNumber: number,
  baselineArtifactId: string,
  candidateArtifactId: string,
  overrides: Partial<VisualDiffAttemptObservation> = {},
): VisualDiffAttemptObservation => ({
  ...base,
  attemptId,
  attemptNumber,
  baselineArtifactId,
  candidateArtifactId,
  status: 'failed',
  findingFingerprints: ['visual-button'],
  ...overrides,
});
const inventory = (
  finalAttemptId: string,
  attemptCount: number,
  variant: VisualSnapshotVariant = base,
): VisualDiffVariantAttemptInventory => ({
  ...variant,
  finalAttemptId,
  attemptCount,
});
const finding = { headSha, fingerprint: 'visual-button', evidenceLevel: 'static_tool' as const };

const assess = (args: {
  expected?: readonly VisualSnapshotVariant[];
  artifacts?: readonly VisualDiffArtifact[];
  selections?: readonly (VisualSnapshotVariant & { artifactId: string })[];
  attemptInventories?: readonly VisualDiffVariantAttemptInventory[];
  attempts?: readonly VisualDiffAttemptObservation[];
}) =>
  assessVisualDiffFinalAttempts({
    currentHeadSha: headSha,
    expected: args.expected ?? [base],
    artifacts: args.artifacts ?? [artifact('baseline'), artifact('candidate', base, headSha)],
    baselineSelections: args.selections ?? [{ ...base, artifactId: 'baseline' }],
    attemptInventories: args.attemptInventories ?? [inventory('attempt-1', 1)],
    attempts: args.attempts ?? [attempt('attempt-1', 1, 'baseline', 'candidate')],
    findings: [finding],
  });

describe('VisualGuard final attempt selection', () => {
  it('matches assessVisualDiffArtifactPairs output for a single attempt', () => {
    const direct = assessVisualDiffArtifactPairs({
      currentHeadSha: headSha,
      expected: [base],
      artifacts: [artifact('baseline'), artifact('candidate', base, headSha)],
      baselineSelections: [{ ...base, artifactId: 'baseline' }],
      observations: [
        {
          baselineArtifactId: 'baseline',
          candidateArtifactId: 'candidate',
          status: 'failed',
          findingFingerprints: ['visual-button'],
        },
      ],
      findings: [finding],
    });
    const selected = assess({});
    expect(selected.variants).toEqual(direct.variants);
    expect(selected.complete).toBe(direct.complete);
    expect(selected.evidence).toEqual(direct.evidence);
    expect(selected.selectedAttempts).toEqual([
      {
        ...base,
        attemptId: 'attempt-1',
        attemptNumber: 1,
        baselineArtifactId: 'baseline',
        candidateArtifactId: 'candidate',
        status: 'failed',
      },
    ]);
    expect(selected.incompleteVariants).toEqual([]);
  });

  it('prevents a previous failure from supplying fingerprints for a later pass', () => {
    const result = assess({
      artifacts: [
        artifact('baseline'),
        artifact('candidate-1', base, headSha),
        artifact('candidate-2', base, headSha),
      ],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'baseline', 'candidate-2', {
          status: 'passed',
          findingFingerprints: [],
        }),
      ],
    });
    expect(result.variants[0]).toMatchObject({ status: 'passed', baseline: 'verified' });
    expect(result.complete).toBe(true);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.selectedAttempts[0]).toMatchObject({
      attemptId: 'attempt-2',
      baselineArtifactId: 'baseline',
      candidateArtifactId: 'candidate-2',
      status: 'passed',
    });
  });

  it('prevents a previous failure from supplying fingerprints for a skipped final comparison', () => {
    const result = assess({
      artifacts: [
        artifact('baseline'),
        artifact('candidate-1', base, headSha),
        artifact('candidate-2', base, headSha),
      ],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'baseline', 'candidate-2', {
          status: 'skipped',
          findingFingerprints: [],
        }),
      ],
    });
    expect(result.variants[0]?.status).toBe('skipped');
    expect(result.complete).toBe(false);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('prevents a previous failure from filling in a missing final candidate artifact', () => {
    const result = assess({
      artifacts: [artifact('baseline'), artifact('candidate-1', base, headSha)],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'baseline', 'missing-candidate', {
          status: 'passed',
          findingFingerprints: [],
        }),
      ],
    });
    expect(result.variants[0]?.status).toBe('missing');
    expect(result.complete).toBe(false);
    expect(result.evidence.availability).toBe('unknown');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('handles a replaced baseline during a retry and retains the selected baseline ID', () => {
    const result = assess({
      artifacts: [
        artifact('old-baseline'),
        artifact('new-baseline'),
        artifact('candidate-1', base, headSha),
        artifact('candidate-2', base, headSha),
      ],
      selections: [{ ...base, artifactId: 'new-baseline' }],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'old-baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'new-baseline', 'candidate-2', {
          status: 'passed',
          findingFingerprints: [],
        }),
      ],
    });
    expect(result.variants[0]).toMatchObject({ status: 'passed', baseline: 'verified' });
    expect(result.complete).toBe(true);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.selectedAttempts[0]).toMatchObject({
      baselineArtifactId: 'new-baseline',
      candidateArtifactId: 'candidate-2',
    });
  });

  it('rejects a final attempt that still references a replaced baseline without falling back', () => {
    const result = assess({
      artifacts: [
        artifact('old-baseline'),
        artifact('new-baseline'),
        artifact('candidate-1', base, headSha),
        artifact('candidate-2', base, headSha),
      ],
      selections: [{ ...base, artifactId: 'new-baseline' }],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'new-baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'old-baseline', 'candidate-2', {
          status: 'passed',
          findingFingerprints: [],
        }),
      ],
    });
    expect(result.variants[0]?.status).toBe('missing');
    expect(result.complete).toBe(false);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('handles repeated artifact references across retries without creating a conflict', () => {
    const result = assess({
      artifacts: [artifact('baseline'), artifact('candidate', base, headSha)],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'baseline', 'candidate', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'baseline', 'candidate', {
          status: 'passed',
          findingFingerprints: [],
        }),
      ],
    });
    expect(result.variants[0]).toMatchObject({ status: 'passed', baseline: 'verified' });
    expect(result.complete).toBe(true);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.selectedAttempts[0]).toMatchObject({
      attemptId: 'attempt-2',
      baselineArtifactId: 'baseline',
      candidateArtifactId: 'candidate',
    });
  });

  it('produces identical results when attempts are reordered', () => {
    const artifacts = [
      artifact('baseline'),
      artifact('candidate-1', base, headSha),
      artifact('candidate-2', base, headSha),
    ];
    const first = attempt('attempt-1', 1, 'baseline', 'candidate-1', {
      status: 'failed',
      findingFingerprints: ['visual-button'],
    });
    const second = attempt('attempt-2', 2, 'baseline', 'candidate-2', {
      status: 'passed',
      findingFingerprints: [],
    });
    const ordered = assess({
      artifacts,
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [first, second],
    });
    const reversed = assess({
      artifacts,
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [second, first],
    });
    expect(reversed).toEqual(ordered);
    expect(reversed.selectedAttempts[0]?.attemptId).toBe('attempt-2');
  });

  it('isolates two variants sharing a story', () => {
    const result = assess({
      expected: [base, mobile],
      artifacts: [
        artifact('desktop-base', base),
        artifact('desktop-1', base, headSha),
        artifact('desktop-2', base, headSha),
        artifact('mobile-base', mobile),
        artifact('mobile-1', mobile, headSha),
        artifact('mobile-2', mobile, headSha),
      ],
      selections: [
        { ...base, artifactId: 'desktop-base' },
        { ...mobile, artifactId: 'mobile-base' },
      ],
      attemptInventories: [inventory('desktop-a2', 2, base), inventory('mobile-a2', 2, mobile)],
      attempts: [
        attempt('desktop-a1', 1, 'desktop-base', 'desktop-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('desktop-a2', 2, 'desktop-base', 'desktop-2', {
          status: 'passed',
          findingFingerprints: [],
        }),
        attempt('mobile-a1', 1, 'mobile-base', 'mobile-1', {
          ...mobile,
          status: 'passed',
          findingFingerprints: [],
        }),
        attempt('mobile-a2', 2, 'mobile-base', 'mobile-2', {
          ...mobile,
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
      ],
    });
    expect(result.variants.map(({ viewport, status }) => ({ viewport, status }))).toEqual([
      { viewport: 'desktop', status: 'passed' },
      { viewport: 'mobile', status: 'failed' },
    ]);
    expect(result.complete).toBe(true);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.selectedAttempts).toHaveLength(2);
  });

  it('reports a stale final candidate without falling back to an earlier current-head failure', () => {
    const result = assess({
      artifacts: [
        artifact('baseline'),
        artifact('candidate-1', base, headSha),
        artifact('candidate-2', base, oldHeadSha),
      ],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'baseline', 'candidate-2', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
      ],
    });
    expect(result.variants[0]?.status).toBe('stale');
    expect(result.complete).toBe(false);
    expect(result.evidence.availability).toBe('unknown');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('marks an incomplete attempt inventory as missing without leaking earlier failures', () => {
    const result = assess({
      artifacts: [artifact('baseline'), artifact('candidate-1', base, headSha)],
      attemptInventories: [inventory('attempt-2', 2)],
      attempts: [
        attempt('attempt-1', 1, 'baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
      ],
    });
    expect(result.variants[0]?.status).toBe('missing');
    expect(result.complete).toBe(false);
    expect(result.evidence.availability).toBe('unknown');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.selectedAttempts).toEqual([]);
    expect(result.incompleteVariants).toEqual([base]);
  });

  it('rejects duplicate attempt identities or numbers within the same variant', () => {
    expect(() =>
      assess({
        attemptInventories: [inventory('attempt-1', 1)],
        attempts: [
          attempt('attempt-1', 1, 'baseline', 'candidate'),
          attempt('attempt-1', 1, 'baseline', 'candidate'),
        ],
      }),
    ).toThrow(/Duplicate VisualGuard attempt/i);
    expect(() =>
      assess({
        attemptInventories: [inventory('attempt-2', 2)],
        attempts: [
          attempt('attempt-1', 1, 'baseline', 'candidate'),
          attempt('attempt-2', 1, 'baseline', 'candidate'),
        ],
      }),
    ).toThrow(/Duplicate VisualGuard attempt/i);
  });

  it('rejects duplicate inventory entries and invalid attempt metadata', () => {
    expect(() =>
      assess({
        attemptInventories: [inventory('attempt-1', 1), inventory('attempt-1', 1)],
      }),
    ).toThrow(/Duplicate VisualGuard attempt inventory/i);
    expect(() =>
      assess({
        attemptInventories: [inventory('attempt-1', 0)],
      }),
    ).toThrow(/Invalid VisualGuard attempt inventory/i);
    expect(() =>
      assess({
        attempts: [attempt('', 1, 'baseline', 'candidate')],
      }),
    ).toThrow(/Invalid VisualGuard attempt observation/i);
  });

  it('treats a final attempt whose number does not match attemptCount as incomplete', () => {
    const result = assess({
      artifacts: [
        artifact('baseline'),
        artifact('candidate-1', base, headSha),
        artifact('candidate-2', base, headSha),
      ],
      attemptInventories: [inventory('attempt-1', 2)],
      attempts: [
        attempt('attempt-1', 1, 'baseline', 'candidate-1', {
          status: 'failed',
          findingFingerprints: ['visual-button'],
        }),
        attempt('attempt-2', 2, 'baseline', 'candidate-2', {
          status: 'passed',
          findingFingerprints: [],
        }),
      ],
    });
    expect(result.variants[0]?.status).toBe('missing');
    expect(result.complete).toBe(false);
    expect(result.incompleteVariants).toEqual([base]);
    expect(result.selectedAttempts).toEqual([]);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });
});
