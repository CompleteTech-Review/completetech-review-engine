import { describe, expect, it } from 'vitest';
import { validateIndependentVotes } from '../src/independence.js';

const deep = { tier: 'deep', modelIdentity: 'model-a', providerFingerprint: 'vendor-a' };
const verifier = { tier: 'verifier', modelIdentity: 'model-b', providerFingerprint: 'vendor-b' };
const pairs = [{ first: 'deep', second: 'verifier' }];

describe('independent vote validation', () => {
  it('accepts distinct models from distinct required vendors', () => {
    expect(() => validateIndependentVotes([deep, verifier], pairs)).not.toThrow();
  });
  it('rejects different models from the same vendor when the preset requires different vendors', () => {
    expect(() =>
      validateIndependentVotes([deep, { ...verifier, providerFingerprint: 'vendor-a' }], pairs),
    ).toThrow();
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
      validateIndependentVotes([deep, { ...verifier, providerFingerprint: 'vendor-a' }], []),
    ).not.toThrow();
  });
});
