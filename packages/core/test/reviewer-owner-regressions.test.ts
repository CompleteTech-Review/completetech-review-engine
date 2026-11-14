import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const owners = [
  (value: string) => `<!--${value}-->`,
  (value: string) => `<i a="${value}">`,
  (value: string) => `![${value}](x)`,
  (value: string) => `\\href{${value}}{}`,
];

describe('removed owner credential recognition', () => {
  it.each(owners)('preserves a Bearer field boundary', (owner) => {
    for (const header of ['Bearer ', 'B&#101;arer '])
      for (const separator of ['', ' '])
        for (const gap of [' ', '\t', '\n']) {
          const result = sanitizePublishedText(
            `before ghs_${'a'.repeat(24)}${separator}${owner(header)}${gap}HIDDENSECRETXYZ9 SENTINEL`,
          );
          expect(result).not.toContain('HIDDENSECRETXYZ9');
          expect(result).toContain('before');
          expect(result).toContain('SENTINEL');
        }
  });
  it.each(owners)('retains hidden installation body evidence', (owner) => {
    for (const body of ['A'.repeat(40), 'A'.repeat(480), '&#65;'.repeat(40)]) {
      const result = sanitizePublishedText(`before ghs_123_${owner(body)}VISIBLETAIL99 SENTINEL`);
      expect(result).not.toContain('VISIBLETAIL99');
      expect(result).not.toContain('ghs');
      expect(result).toContain('before');
      expect(result).toContain('SENTINEL');
    }
  });
  it('combines bounded body evidence from consecutive removals', () => {
    const result = sanitizePublishedText('before ghs_12<!--AAAAAAA--><!--BBBBBBB-->TAIL SENTINEL');
    expect(result).not.toContain('TAIL');
    expect(result).toContain('SENTINEL');
    const interleaved = sanitizePublishedText(
      'before ghs_1<!--AAAAAAA-->b<!--BBBBBBB-->TAIL SENTINEL',
    );
    expect(interleaved).not.toContain('TAIL');
    expect(interleaved).toContain('SENTINEL');
  });
  it('preserves unrelated short token-like prose', () => {
    expect(sanitizePublishedText('before ghs_123_short SENTINEL')).toContain('ghs\\_123\\_short');
  });
});

describe('owned generic header boundaries', () => {
  it.each(owners)('keeps an independent field boundary after a long visible run', (owner) => {
    for (const length of [500, 501, 700])
      for (const header of ['password=', 'pass&#119;ord=', 'api_key=', 'password=&quot;']) {
        const result = sanitizePublishedText(
          `${'a'.repeat(length)}${owner(header)}HIDDENSECRETXYZ9" SENTINEL`,
        );
        expect(result).not.toContain('HIDDENSECRETXYZ9');
        expect(result).toContain('a'.repeat(length));
        expect(result).toContain('SENTINEL');
      }
  });
});
