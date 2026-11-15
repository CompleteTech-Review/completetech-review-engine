import { describe, expect, it } from 'vitest';
import { canonicalManifest } from '../src/agent-manifest-canonical.js';

describe('manifest canonical encoding', () => {
  it.each([
    [
      { 2: 'two', 10: 'ten' },
      '{"10":"ten","2":"two"}',
      'cc671da20fb70568eccb7944d2a17f5c4e82d13c0cff82e03c14bc47ab3514a7',
    ],
    [
      { x: 'é😀' },
      '{"x":"é😀"}',
      '0b26eb8c3cfd385af50154ee4b07f8a20155914d7f5c76dcf7a00d487927ab3e',
    ],
    [
      [0, 1e-7, 1e21],
      '[0,1e-7,1e+21]',
      '6ff74d73cf412fe5bd0f5376bb30b0f98f407cbd2293f1ca730b263b76a50b56',
    ],
  ])('emits fixed generic vector', (input, canonical, checksum) => {
    expect(canonicalManifest(input)).toMatchObject({ canonical, checksum });
  });
  it.each([-0, Infinity, '\u0000', '\ud800', '\udc00', undefined, BigInt(1)])(
    'rejects unsupported values',
    (value) => {
      expect(() => canonicalManifest(value)).toThrow();
    },
  );
  it('rejects NUL and lone surrogates while preserving other controls and valid pairs', () => {
    for (const value of [
      String.fromCharCode(0),
      String.fromCharCode(0xd800),
      String.fromCharCode(0xdc00),
    ])
      expect(() => canonicalManifest(value)).toThrow();
    for (const value of [
      String.fromCharCode(1),
      String.fromCharCode(31),
      String.fromCharCode(127),
      '😀',
    ])
      expect(() => canonicalManifest(value)).not.toThrow();
  });
  it('does not call accessors and rejects cycles, sparse arrays and deep values', () => {
    let invoked = false;
    const object = {
      get value() {
        invoked = true;
        return 1;
      },
    };
    expect(() => canonicalManifest(object)).toThrow();
    expect(invoked).toBe(false);
    const cycle: unknown[] = [];
    cycle.push(cycle);
    expect(() => canonicalManifest(cycle)).toThrow();
    expect(() => canonicalManifest(new Array(1))).toThrow();
    let value: unknown = 1;
    for (let i = 0; i < 33; i++) value = [value];
    expect(() => canonicalManifest(value)).toThrow();
    expect(() => canonicalManifest('x'.repeat(1_048_576))).toThrow();
  });
  it('enforces exact generic resource boundaries independently of V1 fields', () => {
    const domainBytes = Buffer.byteLength('ctr-agent-manifest-v1-sha256-v1\n');
    expect(() => canonicalManifest('x'.repeat(1_048_576 - domainBytes - 2))).not.toThrow();
    expect(() => canonicalManifest('x'.repeat(1_048_576 - domainBytes - 1))).toThrow();
    expect(() => canonicalManifest(Array(99_999).fill(null))).not.toThrow();
    expect(() => canonicalManifest(Array(100_000).fill(null))).toThrow();
    let accepted: unknown = null;
    for (let i = 0; i < 32; i++) accepted = [accepted];
    expect(() => canonicalManifest(accepted)).not.toThrow();
    expect(() => canonicalManifest([accepted])).toThrow();
  });
});
