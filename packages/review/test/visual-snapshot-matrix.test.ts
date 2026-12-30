import { describe, expect, it } from 'vitest';
import {
  assessVisualSnapshotMatrix,
  type VisualSnapshotOutcome,
  type VisualSnapshotVariant,
} from '../src/visual-snapshot-matrix.js';

const headSha = 'a'.repeat(40);
const base: VisualSnapshotVariant = {
  story: 'Button/default',
  viewport: 'desktop',
  theme: 'light',
  browser: 'chromium',
};
const finding = { headSha, fingerprint: 'visual-button', evidenceLevel: 'static_tool' as const };
const outcome = (overrides: Partial<VisualSnapshotOutcome> = {}): VisualSnapshotOutcome => ({
  ...base,
  headSha,
  status: 'failed',
  baseline: 'verified',
  findingFingerprints: ['visual-button'],
  ...overrides,
});
const assess = (
  expected: readonly VisualSnapshotVariant[],
  outcomes: readonly VisualSnapshotOutcome[],
) =>
  assessVisualSnapshotMatrix({ currentHeadSha: headSha, expected, outcomes, findings: [finding] });

describe('VisualGuard screenshot collection matrix', () => {
  it('correlates exact variants and preserves stronger finding evidence', () => {
    const second = { ...base, viewport: 'mobile' };
    const result = assess(
      [base, second],
      [outcome(), outcome({ ...second, status: 'passed', findingFingerprints: [] })],
    );
    expect(result.complete).toBe(true);
    expect(result.variants.map(({ status }) => status)).toEqual(['failed', 'passed']);
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('keeps another viewport failure from reproducing a finding in the expected variant', () => {
    const mobile = { ...base, viewport: 'mobile' };
    const result = assess([base], [outcome({ ...mobile })]);
    expect(result.variants[0]?.status).toBe('missing');
    expect(result.evidence.availability).toBe('unknown');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('distinguishes skipped and missing variants from passing comparisons', () => {
    const second = { ...base, theme: 'dark' };
    const result = assess([base, second], [outcome({ status: 'skipped' })]);
    expect(result.variants.map(({ status }) => status)).toEqual(['skipped', 'missing']);
    expect(result.evidence.availability).toBe('unknown');
  });

  it('treats conflicting duplicate outcomes as unknown collection evidence', () => {
    const result = assess(
      [base],
      [outcome(), outcome({ status: 'passed', findingFingerprints: [] })],
    );
    expect(result.variants[0]?.status).toBe('conflict');
    expect(result.complete).toBe(false);
    expect(result.evidence.availability).toBe('unknown');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('ignores stale head outcomes and distinguishes unverified baselines from verified failures', () => {
    const stale = outcome({ headSha: 'b'.repeat(40) });
    const unverified = outcome({ baseline: 'unverified' });
    const missing = assess([base], [stale]);
    const uncertain = assess([base], [unverified]);
    expect(missing.variants[0]?.status).toBe('stale');
    expect(uncertain.variants[0]).toMatchObject({ status: 'failed', baseline: 'unverified' });
    expect(uncertain.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(uncertain.evidence.availability).toBe('unknown');
  });

  it('reports every expected variant present and passing as available without promoting findings', () => {
    const result = assess([base], [outcome({ status: 'passed', findingFingerprints: [] })]);
    expect(result.complete).toBe(true);
    expect(result.evidence.availability).toBe('available');
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('reports a verified failure without fingerprints as available without promoting findings', () => {
    const marker = `\u0000visualguard-coverage:${JSON.stringify([base.story, base.viewport, base.theme, base.browser])}`;
    const result = assessVisualSnapshotMatrix({
      currentHeadSha: headSha,
      expected: [base],
      outcomes: [outcome({ findingFingerprints: [] })],
      findings: [{ ...finding, fingerprint: marker }],
    });
    expect(result.variants[0]).toMatchObject({ status: 'failed', baseline: 'verified' });
    expect(result.complete).toBe(true);
    expect(result.evidence.availability).toBe('available');
    expect(result.evidence.card).toBe(
      'Current CI visual evidence is available, but none reproduces a finding.',
    );
    expect(result.evidence.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('rejects invalid or unbounded expected sets', () => {
    expect(() => assess([], [])).toThrow('1 to 500');
    expect(() =>
      assess(
        Array.from({ length: 501 }, (_, i) => ({ ...base, story: `s${i}` })),
        [],
      ),
    ).toThrow('1 to 500');
    expect(() => assess([base, base], [])).toThrow('Duplicate VisualGuard expected variant');
  });
});
