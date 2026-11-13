import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

// Synthetic only. GitHub treats installation tokens as opaque; the sanitizer
// recognizes their public prefix, not the meaning or authenticity of JWT claims.
const statelessToken = 'ghs_123_' + 'a'.repeat(180) + '.' + 'b'.repeat(180) + '.' + 'c'.repeat(150);

describe('GitHub installation token publication redaction', () => {
  it.each([
    ['app-qualified stateless', statelessToken],
    ['dotted', 'ghs_' + 'a'.repeat(36) + '.' + 'b'.repeat(36) + '.' + 'c'.repeat(36)],
    ['hyphenated', 'ghs_' + 'a'.repeat(36) + '-' + 'b'.repeat(36)],
    ['additional underscores', 'ghs_123_' + 'a'.repeat(36) + '_' + 'b'.repeat(36)],
    ['trailing allowed hyphen', statelessToken + '-'],
    ['trailing allowed underscore', statelessToken + '_'],
    ['trailing allowed period', statelessToken + '.'],
    ['legacy installation', 'ghs_' + 'a'.repeat(36)],
    ['legacy twenty-character detection', 'ghs_' + 'a'.repeat(20)],
  ])('redacts the entire %s token and preserves surrounding prose', (_shape, token) => {
    expect(sanitizePublishedText(`before ${token} after`)).toBe('before \\[REDACTED\\] after');
  });

  it('does not let an adjacent identifier hide the installation-token prefix', () => {
    expect(sanitizePublishedText(`trace_${statelessToken}`)).toBe('trace\\_\\[REDACTED\\]');
  });

  it.each([
    ['HTML entities', statelessToken.replaceAll('_', '&#95;').replaceAll('.', '&#46;')],
    ['Markdown escapes', statelessToken.replaceAll('_', '\\_')],
    ['code span', '`' + statelessToken + '`'],
    ['code fence', '```text\n' + statelessToken + '\n```'],
    ['invisible characters', statelessToken.replaceAll('_', '_\u200b')],
  ])('does not reveal token segments through %s', (_shape, text) => {
    const sanitized = sanitizePublishedText(`before\n${text}\nafter`);
    expect(sanitized).toContain('REDACTED');
    expect(sanitized).not.toContain('ghs');
    expect(sanitized).not.toMatch(/a{20}|b{20}|c{20}/);
    expect(sanitized).toContain('before');
    expect(sanitized).toContain('after');
  });

  it.each([
    statelessToken.replaceAll('_', '\\_'),
    statelessToken.replaceAll('_', '\\_').replaceAll('.', '\\.'),
    (statelessToken + '-_').replaceAll('_', '\\_').replaceAll('-', '\\-'),
  ])('keeps the whole credential absent in CommonMark-rendered publication output', (input) => {
    const rendered = new MarkdownIt('commonmark').render(
      sanitizePublishedText(`before ${input} after`),
    );
    expect(rendered).toBe('<p>before [REDACTED] after</p>\n');
  });

  it('redacts before output bounds can expose a prefix or signature fragment', () => {
    const token = 'ghs_123_' + 'a'.repeat(20_000) + '.' + 'b'.repeat(180);
    for (const maxLength of [8, 64, 4000]) {
      const sanitized = sanitizePublishedText(token, { maxLength });
      expect(Array.from(sanitized).length).toBeLessThanOrEqual(maxLength);
      expect(sanitized).not.toContain('ghs');
      expect(sanitized).not.toMatch(/a{4}|b{4}/);
    }
  });

  it('preserves ordinary prose and unrelated JWT-shaped identifiers', () => {
    expect(sanitizePublishedText('before eyJhbGciOiJub25lIn0.ordinary.identifier after')).toBe(
      'before eyJhbGciOiJub25lIn0.ordinary.identifier after',
    );
    expect(sanitizePublishedText('GitHub installation tokens use a ghs_ prefix.')).toBe(
      'GitHub installation tokens use a ghs\\_ prefix.',
    );
  });

  it.each(['ghp', 'gho', 'ghu', 'ghr'])('preserves existing %s credential redaction', (prefix) => {
    expect(sanitizePublishedText(`before ${prefix}_${'a'.repeat(36)} after`)).toBe(
      'before \\[REDACTED\\] after',
    );
  });
});
