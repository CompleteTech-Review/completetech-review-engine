import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const owners = [
  "<i a='password=&quot;'>",
  '<!--password=&quot;-->',
  '![password=&quot;](x)',
  '\\href{password=&quot;}{}',
];
const installation = 'ghs_' + 'a'.repeat(24);

describe('generic recognition before installation replacement', () => {
  it.each(owners)('protects a quoted continuation owned by %s', (owner) => {
    for (const prefix of ['', installation]) {
      const result = sanitizePublishedText(
        `before ${prefix}${owner}FIRSTPART syntheticSecretTail9" SENTINEL`,
      );
      expect(result).not.toContain('FIRSTPART');
      expect(result).not.toContain('syntheticSecretTail9');
      expect(result).toContain('before');
      expect(result).toContain('SENTINEL');
    }
  });
});
