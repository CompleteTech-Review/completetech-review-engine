import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/index.js';

// Deliberately synthetic character-shape fixtures: no JWT signing or decoding.
const header = 'eyJhbGciOiJFUzI1NiJ9';
const payload = 'PayloadCanary_A-z09'.repeat(18).slice(0, 320);
const signature = 'SignatureCanary_A-z09'.repeat(9).slice(0, 166);
const installation = `ghs_1234567_${header}.${payload}.${signature}`;
const replacement = '[REDACTED]';
const prose = (value: string) => `Evidence before ${value} evidence after`;

describe('stateless installation token character shapes', () => {
  it.each([
    ['app-qualified JWT', installation],
    ['dotted body', `ghs_${'A'.repeat(36)}.${payload}.${signature}`],
    ['hyphenated body', `ghs_${'B'.repeat(36)}-${payload}-${signature}`],
  ])('removes the entire %s without retaining payload or signature', (_, credential) => {
    expect(installation).toHaveLength(520);
    expect(sanitizePublishedText(prose(credential))).toBe(
      'Evidence before \\[REDACTED\\] evidence after',
    );
  });

  it.each(['_', '-', '.', '_TrailingCanary-Az09._-'])(
    'removes allowed trailing characters %s through the next whitespace delimiter',
    (trailer) => {
      expect(sanitizePublishedText(prose(installation + trailer))).toBe(
        'Evidence before \\[REDACTED\\] evidence after',
      );
    },
  );

  it.each([
    ['entity decoding', (value: string) => value.replaceAll('_', '&#95;').replaceAll('.', '&#46;')],
    ['Markdown escapes', (value: string) => value.replaceAll('_', '\\_').replaceAll('-', '\\-')],
    ['emphasis', (value: string) => `**${value}**`],
    ['inline code', (value: string) => `\`${value}\``],
    ['fenced code', (value: string) => `\n\n\`\`\`text\n${value}\n\`\`\`\n\n`],
    ['indented code', (value: string) => `\n\n    ${value}\n\n`],
    ['link label', (value: string) => `[${value}](relative-destination)`],
  ])('redacts the complete value across %s', (_, wrap) => {
    const result = sanitizePublishedText(prose(wrap(installation)));
    expect(result).toBe(sanitizePublishedText(prose(wrap(replacement))));
    expect(result).toContain('Evidence before');
    expect(result).toContain('evidence after');
    expect(result).toContain('REDACTED');
  });

  it.each([1, 7, 20, 40, 96, 200, 4000])(
    'redacts before applying a %i-character output limit',
    (maxLength) => {
      for (const input of [installation, `\`${installation}\``, `**${installation}**`]) {
        const options = { maxLength, singleLine: true };
        const output = sanitizePublishedText(prose(input), options);
        expect(output).toBe(
          sanitizePublishedText(prose(input.replace(installation, replacement)), options),
        );
        expect(Array.from(output).length).toBeLessThanOrEqual(maxLength);
      }
    },
  );

  it.each(['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'])(
    'preserves redaction of legacy %s credentials',
    (prefix) => {
      expect(sanitizePublishedText(prose(prefix + 'L'.repeat(36)))).toBe(
        'Evidence before \\[REDACTED\\] evidence after',
      );
    },
  );

  it('preserves unrelated JWT-shaped text and ordinary prose', () => {
    const jwt = `${header}.PublicPayloadCanary.PublicSignatureCanary`;
    const ordinary = `Explain ${jwt}; preserve the prose and version 2.4.1`;
    expect(sanitizePublishedText(ordinary)).toBe(ordinary);
  });
});
