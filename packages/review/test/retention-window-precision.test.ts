import { describe, expect, it } from 'vitest';
import { assessDataStewardRetentionHarness } from '../src/datasteward-retention-harness.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-a',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};
const assertion = {
  assetId: 'store-a',
  ruleRevision: 'rule-7',
  windowStart: '2026-01-01T00:00:00.123400Z',
  windowEnd: '2026-01-01T00:00:00.123600Z',
  assertionId: 'delete-a',
  findingId: finding.id,
};
const observation = {
  attemptId: 'attempt-a',
  ...assertion,
  applicable: true,
  observedAt: assertion.windowStart,
  outcome: 'failed' as const,
  verification: 'complete' as const,
};
const assess = (assertions: unknown[], observations: unknown[]) =>
  assessDataStewardRetentionHarness(
    { scope, finding, complete: true, assertions, observations },
    scope,
  );

describe('DataSteward retention window precision', () => {
  it('includes exact fractional endpoints and excludes one fractional unit outside', () => {
    for (const observedAt of [assertion.windowStart, assertion.windowEnd]) {
      expect(assess([assertion], [{ ...observation, observedAt }]).evidenceLevel).toBe(
        'test_reproduced',
      );
    }
    for (const observedAt of ['2026-01-01T00:00:00.123399Z', '2026-01-01T00:00:00.123601Z']) {
      expect(assess([assertion], [{ ...observation, observedAt }]).evidenceLevel).toBe(
        'model_inferred',
      );
    }
  });

  it('treats padded fractions as equal and compares offsets across midnight', () => {
    const padded = {
      ...assertion,
      windowStart: '2026-01-01T00:00:00.1234000Z',
      windowEnd: '2026-01-01T00:00:00.1236000Z',
    };
    expect(
      assess(
        [padded],
        [{ ...observation, ...padded, observedAt: '2025-12-31T19:00:00.123400-05:00' }],
      ).evidenceLevel,
    ).toBe('test_reproduced');
    const offsetWindow = {
      ...assertion,
      windowStart: '2026-01-01T00:30:00.000Z',
      windowEnd: '2026-01-01T01:30:00.000Z',
    };
    expect(
      assess(
        [offsetWindow],
        [{ ...observation, ...offsetWindow, observedAt: '2025-12-31T20:30:00.000-05:00' }],
      ).evidenceLevel,
    ).toBe('test_reproduced');
  });

  it('rejects reversed windows within one millisecond for assertions and observations', () => {
    const reversed = {
      ...assertion,
      windowStart: '2026-01-01T00:00:00.123501Z',
      windowEnd: '2026-01-01T00:00:00.123500Z',
    };
    expect(() => assess([reversed], [])).toThrow('Invalid DataSteward retention harness summary');
    expect(() => assess([assertion], [{ ...observation, ...reversed }])).toThrow(
      'Invalid DataSteward retention harness summary',
    );
  });

  it('promotes only eligible failed observations and keeps separate asset attempts bound', () => {
    const other = {
      ...assertion,
      assetId: 'store-b',
      assertionId: 'delete-b',
      findingId: finding.id,
    };
    const result = assess(
      [assertion, other],
      [
        { ...observation, attemptId: 'failed-a', observedAt: assertion.windowEnd },
        { ...observation, ...other, attemptId: 'pending-b', outcome: 'pending-deadline' },
      ],
    );
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.card).toBe(result.summary);
    expect(result.card).toBe('Matching CI evidence supports this finding.');
    expect(
      assess([assertion], [{ ...observation, outcome: 'pending-deadline' }]).evidenceLevel,
    ).toBe('model_inferred');
  });
});
