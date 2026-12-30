import { describe, expect, it } from 'vitest';
import { assessPlatformDeviceSessionResults } from '../src/platform-device-session-results.js';

const scope = { installationId: 7, repositoryId: 19, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  testIdentity: 'checkout.spec.ts › completes purchase',
  evidenceLevel: 'static_tool' as const,
};
const result = {
  ...scope,
  provider: 'browserstack',
  sessionId: 'opaque-session',
  attempt: 1,
  device: 'Pixel 8',
  operatingSystem: 'Android 15',
  browserVersion: 'Chrome 131',
  testIdentity: 'checkout.spec.ts › completes purchase',
  association: { findingId: finding.id, independentlyVerified: true },
  sessionStatus: 'completed',
  result: 'assertion_failed',
  source: 'test',
  evidenceRef: 'opaque-result-1',
  supportedDevice: true,
};
const input = { scope, finding, complete: true, results: [result] };

describe('BrowserStack and Sauce Labs session results', () => {
  it('promotes a matching completed assertion failure with its execution identity', () => {
    expect(assessPlatformDeviceSessionResults(input)).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['opaque-result-1'],
      matches: [
        {
          provider: 'browserstack',
          sessionId: 'opaque-session',
          attempt: 1,
          device: 'Pixel 8',
          operatingSystem: 'Android 15',
          browserVersion: 'Chrome 131',
          testIdentity: 'checkout.spec.ts › completes purchase',
        },
      ],
    });
  });

  it('keeps matching tests on different browser versions distinct', () => {
    const v132 = { ...result, browserVersion: 'Chrome 132', evidenceRef: 'opaque-result-2' };
    expect(
      assessPlatformDeviceSessionResults({ ...input, results: [result, v132] }).matches,
    ).toHaveLength(2);
  });

  it('keeps provider-local session ID collisions separate', () => {
    const sauce = { ...result, provider: 'sauce-labs', evidenceRef: 'opaque-sauce-result' };
    expect(
      assessPlatformDeviceSessionResults({ ...input, results: [result, sauce] }).evidenceRefs,
    ).toEqual(['opaque-result-1', 'opaque-sauce-result']);
  });

  it('does not promote conflicting outcomes for the same provider attempt', () => {
    const conflict = { ...result, result: 'assertion_passed', evidenceRef: 'opaque-conflict' };
    expect(
      assessPlatformDeviceSessionResults({ ...input, results: [result, conflict] }),
    ).toMatchObject({
      evidenceLevel: 'static_tool',
      evidenceRefs: [],
      conflicts: 1,
    });
  });

  it.each([
    ['provisioning_error', 'failed'],
    ['device_unavailable', 'not_run'],
    ['cancelled', 'not_run'],
    ['completed', 'unrelated_failure'],
    ['completed', 'assertion_passed'],
  ])('does not treat %s / %s as a reproduced assertion', (sessionStatus, outcome) => {
    expect(
      assessPlatformDeviceSessionResults({
        ...input,
        results: [{ ...result, sessionStatus, result: outcome }],
      }).evidenceLevel,
    ).toBe('static_tool');
  });

  it('rejects unsupported devices as promotion evidence', () => {
    expect(
      assessPlatformDeviceSessionResults({
        ...input,
        results: [{ ...result, supportedDevice: false }],
      }),
    ).toMatchObject({ evidenceLevel: 'static_tool', evidenceRefs: [] });
  });

  it('requires independently verified finding association and exact test identity', () => {
    for (const association of [
      { findingId: finding.id, independentlyVerified: false },
      { findingId: 'other-finding', independentlyVerified: true },
    ]) {
      expect(
        assessPlatformDeviceSessionResults({ ...input, results: [{ ...result, association }] })
          .evidenceRefs,
      ).toEqual([]);
    }
    expect(
      assessPlatformDeviceSessionResults({
        ...input,
        finding: { ...finding, testIdentity: 'other test' },
      }).evidenceRefs,
    ).toEqual([]);
  });

  it('requires matching current head and repository scope', () => {
    expect(() =>
      assessPlatformDeviceSessionResults({
        ...input,
        finding: { ...finding, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
    expect(() =>
      assessPlatformDeviceSessionResults({
        ...input,
        scope: { ...scope, repositoryId: 20 },
      }),
    ).toThrow();
    expect(() =>
      assessPlatformDeviceSessionResults({
        ...input,
        results: [{ ...result, headSha: 'b'.repeat(40) }],
      }),
    ).toThrow();
  });

  it('does not infer runtime verification from provider and reports empty evidence', () => {
    const runtime = { ...result, source: 'test', evidenceRef: 'test-only' };
    expect(assessPlatformDeviceSessionResults({ ...input, results: [runtime] }).evidenceLevel).toBe(
      'test_reproduced',
    );
    const empty = assessPlatformDeviceSessionResults({ ...input, results: [] });
    expect(empty.card).toBe(
      'No BrowserStack or Sauce Labs session evidence is available for this review.',
    );
    expect(empty.summary).toBe(empty.card);
  });

  it('rejects provider URLs and credentials in strict synthetic records', () => {
    expect(() =>
      assessPlatformDeviceSessionResults({
        ...input,
        results: [{ ...result, sessionUrl: 'https://example.invalid/session' }],
      }),
    ).toThrow();
  });
});
