import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

describe('parser accepted destination credentials', () => {
  it.each(['![]', '[]'])('protects %s destination continuations', (label) => {
    for (const [opener, closer] of [
      ['"', '"'],
      ['&quot;', '"'],
      ['{', '}'],
      ['[', ']'],
    ])
      for (const gap of [' ', '\t', '\n']) {
        const result = sanitizePublishedText(
          `before ${label}(password=${opener})${gap}FIRSTPART HIDDENSECRETXYZ9${closer} SENTINEL`,
        );
        expect(result).not.toContain('FIRSTPART');
        expect(result).not.toContain('HIDDENSECRETXYZ9');
        expect(result).toContain('before');
        expect(result).toContain('SENTINEL');
      }
  });
  it('does not decode percent escapes as destination grammar', () => {
    const result = sanitizePublishedText('before ![](password=%22) ORDINARY words SENTINEL');
    expect(result).toContain('ORDINARY words SENTINEL');
  });
});
