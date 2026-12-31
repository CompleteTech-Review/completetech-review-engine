import { describe, expect, it } from 'vitest';
import { assessVisualSnapshotMatrix } from '../src/visual-snapshot-matrix.js';
import {
  selectVisualVariantRetryOutcomes,
  type VisualVariantRetryAttempt,
  type VisualVariantRetrySelectionInput,
} from '../src/visual-variant-retry-selection.js';
import { assessVisualGuardEvidence } from '../src/visualguard-evidence.js';

const scope = {
  installationId: 17,
  repositoryId: 42,
  reviewedHeadSha: 'a'.repeat(40),
};
const base = { story: 'Button/default', viewport: 'desktop', theme: 'light', browser: 'chromium' };
const variant = (overrides: Partial<typeof base> = {}) => ({ ...base, ...overrides });
const row = (overrides: Partial<VisualVariantRetryAttempt> = {}): VisualVariantRetryAttempt => ({
  ...scope,
  ...base,
  attemptId: 'attempt-1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'attempt-1',
  status: 'failed',
  baseline: 'verified',
  findingFingerprints: ['visual-button'],
  ...overrides,
});
const select = (
  attempts: VisualVariantRetrySelectionInput['attempts'],
  expected = [base],
  overrides = {},
) => selectVisualVariantRetryOutcomes({ scope, expected, attempts, ...overrides });
const matrix = (selection: ReturnType<typeof selectVisualVariantRetryOutcomes>) =>
  assessVisualSnapshotMatrix({
    currentHeadSha: scope.reviewedHeadSha,
    expected: selection.expected,
    outcomes: selection.outcomes,
    findings: [
      {
        headSha: scope.reviewedHeadSha,
        fingerprint: 'visual-button',
        evidenceLevel: 'static_tool',
      },
    ],
  });

describe('VisualGuard variant retry selection', () => {
  it('selects the passing final attempt and never carries an earlier failure fingerprint', () => {
    const selection = select([
      row({ attemptCount: 2, finalAttemptId: 'attempt-2' }),
      row({
        attemptId: 'attempt-2',
        attemptNumber: 2,
        attemptCount: 2,
        finalAttemptId: 'attempt-2',
        status: 'passed',
        findingFingerprints: [],
      }),
    ]);
    expect(selection.outcomes).toHaveLength(1);
    expect(selection.outcomes[0]).toMatchObject({ status: 'passed', findingFingerprints: [] });
    expect(matrix(selection).evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('uses a failing final attempt after an earlier pass', () => {
    const selection = select([
      row({
        attemptCount: 2,
        finalAttemptId: 'attempt-2',
        status: 'passed',
        findingFingerprints: [],
      }),
      row({
        attemptId: 'attempt-2',
        attemptNumber: 2,
        attemptCount: 2,
        finalAttemptId: 'attempt-2',
      }),
    ]);
    expect(matrix(selection).evidence.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('rejects inconsistent terminal declarations and duplicate conflicting final outcomes', () => {
    expect(() =>
      select([
        row({ attemptCount: 2, finalAttemptId: 'attempt-2' }),
        row({
          attemptId: 'attempt-2',
          attemptNumber: 2,
          attemptCount: 2,
          finalAttemptId: 'attempt-2',
        }),
        row({
          attemptId: 'attempt-2',
          attemptNumber: 2,
          attemptCount: 2,
          finalAttemptId: 'attempt-2',
          status: 'passed',
          findingFingerprints: [],
        }),
      ]),
    ).toThrow(/duplicate|conflict/i);
  });

  it('keeps a variant unavailable when its attested final attempt is absent', () => {
    const result = select([row({ attemptCount: 2, finalAttemptId: 'attempt-2' })]);
    expect(result.outcomes).toEqual([]);
    expect(result.missing).toEqual([base]);
    expect(matrix(result).variants[0]?.status).toBe('missing');
  });

  it('allows attempt IDs to repeat across variants and binds rows to their full variant', () => {
    const mobile = variant({ viewport: 'mobile' });
    const selection = select([row(), row({ ...mobile })], [base, mobile]);
    expect(selection.outcomes).toHaveLength(2);
    expect(matrix(selection).variants.map(({ status }) => status)).toEqual(['failed', 'failed']);
  });

  it('is independent of record order', () => {
    const records = [
      row({ attemptCount: 2, finalAttemptId: 'attempt-2' }),
      row({
        attemptId: 'attempt-2',
        attemptNumber: 2,
        attemptCount: 2,
        finalAttemptId: 'attempt-2',
        status: 'passed',
        findingFingerprints: [],
      }),
    ];
    expect(select(records).outcomes).toEqual(select([...records].reverse()).outcomes);
  });

  it('requires exact repository, installation and reviewed head scope', () => {
    for (const changed of [
      { repositoryId: 43 },
      { installationId: 18 },
      { reviewedHeadSha: 'b'.repeat(40) },
    ]) {
      expect(() => select([row(changed)])).toThrow(/scope mismatch/i);
    }
    expect(() => select([row()], [base], { scope: { ...scope, repositoryId: 43 } })).toThrow(
      /scope mismatch/i,
    );
  });

  it('preserves skipped, unverified and clean outcomes through matrix assessment', () => {
    const skipped = select([row({ status: 'skipped' })]);
    const unverified = select([row({ baseline: 'unverified' })]);
    const clean = select([row({ status: 'passed', findingFingerprints: [] })]);
    expect(matrix(skipped).variants[0]?.status).toBe('skipped');
    expect(matrix(skipped).evidence.availability).toBe('unknown');
    expect(matrix(unverified).evidence.availability).toBe('unknown');
    expect(matrix(clean).evidence.availability).toBe('available');
    expect(matrix(clean).evidence.findings[0]?.card).toBe(
      'No matching CI evidence for this finding.',
    );
  });

  it('keeps stronger findings and states plainly when complete evidence is absent', () => {
    const stronger = assessVisualSnapshotMatrix({
      currentHeadSha: scope.reviewedHeadSha,
      expected: [base],
      outcomes: select([row({ status: 'failed' })]).outcomes,
      findings: [
        {
          headSha: scope.reviewedHeadSha,
          fingerprint: 'visual-button',
          evidenceLevel: 'runtime_verified',
        },
      ],
    });
    expect(stronger.evidence.findings[0]?.evidenceLevel).toBe('runtime_verified');
    const absent = assessVisualGuardEvidence([], {
      currentHeadSha: scope.reviewedHeadSha,
      complete: true,
      evidence: [],
    });
    expect(absent.availability).toBe('absent');
    expect(absent.card).toBe('No current CI visual evidence is available for this review.');
  });
});
