import { describe, expect, it } from 'vitest';
import { validateIndependentVotes } from '../src/independence.js';

const fingerprintA = `sha256:${'a'.repeat(64)}`;
const fingerprintB = `sha256:${'b'.repeat(64)}`;
const deep = { tier: 'deep', modelIdentity: 'model-a', providerFingerprint: fingerprintA };
const verifier = { tier: 'verifier', modelIdentity: 'model-b', providerFingerprint: fingerprintB };
const pairs = [{ first: 'deep', second: 'verifier' }];

describe('independent vote validation', () => {
  it('accepts distinct models from distinct required vendors', () => {
    expect(() => validateIndependentVotes([deep, verifier], pairs)).not.toThrow();
  });
  it('rejects different models from the same vendor when the preset requires different vendors', () => {
    expect(() =>
      validateIndependentVotes([deep, { ...verifier, providerFingerprint: fingerprintA }], pairs),
    ).toThrow();
  });
  it('rejects malformed provider fingerprints even without a vendor requirement', () => {
    for (const fingerprint of [
      'unknown',
      `sha256:${'a'.repeat(63)}`,
      `sha256:${'a'.repeat(65)}`,
      `sha256:${'A'.repeat(64)}`,
      `sha256:${'g'.repeat(64)}`,
      `${fingerprintB}\n`,
    ]) {
      expect(() =>
        validateIndependentVotes([deep, { ...verifier, providerFingerprint: fingerprint }], pairs),
      ).toThrow();
      expect(() =>
        validateIndependentVotes([deep, { ...verifier, providerFingerprint: fingerprint }], []),
      ).toThrow();
    }
  });
  it('rejects aliases or revisions of the same canonical model even across vendors', () => {
    expect(() =>
      validateIndependentVotes([deep, { ...verifier, modelIdentity: 'model-a' }], pairs),
    ).toThrow();
    expect(() =>
      validateIndependentVotes([deep, { ...verifier, modelIdentity: 'model-a' }], []),
    ).toThrow();
  });
  it('rejects missing, ambiguous, malformed and self-referential requirements', () => {
    expect(() => validateIndependentVotes([deep], pairs)).toThrow();
    expect(() => validateIndependentVotes([deep, verifier, verifier], pairs)).toThrow();
    expect(() =>
      validateIndependentVotes([deep, { ...verifier, modelIdentity: '' }], pairs),
    ).toThrow();
    expect(() =>
      validateIndependentVotes([deep, { ...verifier, providerFingerprint: ' ' }], pairs),
    ).toThrow();
    expect(() =>
      validateIndependentVotes([deep, verifier], [{ first: 'deep', second: 'deep' }]),
    ).toThrow();
    expect(() => validateIndependentVotes([], [])).toThrow();
  });
  it('allows the same vendor when no vendor independence is required', () => {
    expect(() =>
      validateIndependentVotes([deep, { ...verifier, providerFingerprint: fingerprintA }], []),
    ).not.toThrow();
  });
});
