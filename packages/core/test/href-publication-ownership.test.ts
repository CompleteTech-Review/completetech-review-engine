import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const markdown = new MarkdownIt('commonmark');
const render = (text: string) => markdown.render(sanitizePublishedText(text));
const first = 'first argument evidence';
const second = 'important evidence';
const token = 'ghs_123_' + 'a'.repeat(24) + '.' + 'b'.repeat(24) + '.' + 'c'.repeat(24);

function retainsArguments(input: string): void {
  const result = render(input);
  expect(result).toContain(first);
  expect(result).toContain(second);
  expect(result).toContain('before');
  expect(result).toContain('after');
  expect(result).not.toContain('[link removed]');
}

describe('LaTeX-style cleanup requires owned syntax', () => {
  it.each(['&#92;', '&#x5c;', '&bsol;', '\\\\'])(
    'does not give a decoded or escaped backslash href ownership (%s)',
    (slash) => retainsArguments(`before ${slash}href{${first}}{${second}} after`),
  );

  it.each([
    `before \`\\href{${first}}{${second}}\` after`,
    `before\n\n\`\`\`text\n\\href{${first}}{${second}}\n\`\`\`\n\nafter`,
    `before\n\n    \\href{${first}}{${second}}\n\nafter`,
  ])('does not give literal code href ownership (%s)', retainsArguments);

  it.each([
    `\\href&#123;${first}}{${second}}`,
    `\\href{${first}&#125;{${second}}`,
    `\\href{${first}}&#123;${second}}`,
    `\\href{${first}}{${second}&#125;`,
  ])('does not give decoded braces href ownership (%s)', (href) =>
    retainsArguments(`before ${href} after`),
  );

  it('still cleans up supported raw-prose href syntax', () => {
    expect(render(`before \\href{${first}}{${second}} after`)).toBe(
      `<p>before ${second} [link removed] after</p>\n`,
    );
  });

  it.each(['&#x200b;', '&#xE000;CTRQK0&#xE001;'])(
    'does not let global privacy cleanup synthesize href or reference-image ownership (%s)',
    (separator) => {
      retainsArguments(`before \\hr${separator}ef{${first}}{${second}} after`);
      const result = render(
        `before !${separator}[public hint][ref] after\n\n[ref]: https://example.invalid trailing prose`,
      );
      expect(result).toContain('public hint');
      expect(result).not.toContain('[image removed]');
      expect(result).not.toContain('https://');
    },
  );
});

describe('href ownership remains separate from global privacy matching', () => {
  it.each(['', '`'])(
    'still removes URL and email text independently of code ownership (%s)',
    (code) => {
      const result = render(
        `before ${code}https://example.invalid/path reader@example.invalid${code} after`,
      );
      expect(result).not.toContain('https://');
      expect(result).not.toContain('reader@example.invalid');
      expect(result).toContain('[link removed]');
      expect(result).toContain('before');
      expect(result).toContain('after');
    },
  );

  it.each(['', 'Bearer ', 'password='])(
    'redacts the entire token across supported raw href cleanup (%s)',
    (assignment) => {
      const represented = token.replace(
        'b'.repeat(24),
        '\\href{not-a-url}{' + 'b'.repeat(24) + '}',
      );
      const result = render(`before ${assignment}${represented} after`);
      expect(result).not.toMatch(/ghs_|a{20}|b{20}|c{20}/);
      expect(result).toContain('[REDACTED]');
      expect(result).toContain('before');
      expect(result).toContain('after');
    },
  );

  it.each(['&#92;href', '`\\href'])(
    'retains literal href arguments while redacting recognized credentials (%s)',
    (prefix) => {
      const closing = prefix.startsWith('`') ? '`' : '';
      const result = render(`before ${prefix}{${first} ${token}}{${second}}${closing} after`);
      expect(result).toContain(first);
      expect(result).toContain(second);
      expect(result).toContain('[REDACTED]');
      expect(result).not.toMatch(/ghs_|a{20}|b{20}|c{20}/);
    },
  );
});
