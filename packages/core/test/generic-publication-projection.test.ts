import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const markdown = new MarkdownIt('commonmark');
const tail = 'syntheticSecretTail9';
const removals = [
  '<!-- hidden -->',
  '<em>',
  '![pixel](https://example.invalid)',
  '[hint](https://example.invalid)',
  '<span title="hidden">',
  '\\href{https://example.invalid}{hint}',
] as const;

function visible(input: string): string {
  return markdown.render(sanitizePublishedText(input));
}

describe('generic credentials on canonical publication projections', () => {
  it.each(removals)('redacts an unquoted value through removed markup (%s)', (markup) => {
    const rendered = visible('before password=prefix' + markup + tail + ' after');
    expect(rendered).toContain('before password=[REDACTED]');
    expect(rendered).not.toContain(tail);
    expect(rendered).not.toContain('prefix');
    expect(rendered).toContain(' after');
  });

  it.each(removals)('redacts a bearer value through removed markup (%s)', (markup) => {
    const rendered = visible('before Bearer abc' + markup + tail + ' after');
    expect(rendered).toContain('before Bearer [REDACTED]');
    expect(rendered).not.toContain(tail);
    expect(rendered).toContain(' after');
  });

  it.each(removals)('redacts legacy token fragments through removed markup (%s)', (markup) => {
    const rendered = visible('before ghp_' + 'a'.repeat(15) + markup + 'b'.repeat(21) + ' after');
    expect(rendered).toContain('before [REDACTED]');
    expect(rendered).not.toMatch(/a{15}|b{21}/);
    expect(rendered).toContain(' after');
  });

  it.each([
    'password="prefix<!-- hidden -->' + tail + '"',
    '{"db/password": "prefix![x](https://example.invalid)' + tail + '", "keep": "safe"}',
    'password={"nested": "prefix<em>' + tail + '</em>"}',
    'password=["prefix![x](https://example.invalid)' + tail + '"]',
    'password={"nested": "prefix<!-- hidden -->' + tail,
    'password="prefix<!-- hidden -->' + tail + '",secret="othersecret"',
  ])('retains quoted/composite fail-closed behavior (%s)', (assignment) => {
    const rendered = visible('before ' + assignment + '\n\nafter');
    expect(rendered).toContain('before');
    expect(rendered).toContain('[REDACTED]');
    expect(rendered).not.toContain(tail);
    expect(rendered).not.toContain('othersecret');
    if (!assignment.endsWith(tail)) expect(rendered).toContain('after');
  });

  it('redacts a private key through generated markers without losing surrounding evidence', () => {
    const rendered = visible(
      'before\n\n-----BEGIN RSA PRIVATE KEY-----\nabc<em>' +
        tail +
        '</em>\n-----END RSA PRIVATE KEY-----\n\nafter',
    );
    expect(rendered).toContain('before');
    expect(rendered).toContain('after');
    expect(rendered).not.toContain(tail);
    expect(rendered).not.toContain('PRIVATE KEY');
  });

  it('keeps real whitespace and unrelated removal markers outside a scalar value', () => {
    const rendered = visible('![first](x) before password=short after ![last](x)');
    expect(rendered).toBe(
      '<p>[image removed] before password=[REDACTED] after [image removed]</p>\n',
    );
  });

  it.each([
    '`g*hs_' + 'a'.repeat(20) + '`',
    '`g~hs_' + 'a'.repeat(20) + '`',
    '\n```\ng*hs_' + 'a'.repeat(20) + '\n```\n',
  ])('keeps literal code punctuation as evidence (%s)', (code) => {
    const rendered = visible('before ' + code + ' after');
    expect(rendered).toMatch(/g[*~]hs_aaaaaaaaaaaaaaaaaaaa/);
    expect(rendered).not.toContain('[REDACTED]');
    expect(rendered).toContain('before');
    expect(rendered).toContain('after');
  });
});
