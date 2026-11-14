import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const markdown = new MarkdownIt('commonmark');
const render = (text: string) => markdown.render(sanitizePublishedText(text));
const body = 'a'.repeat(24);

describe('publication cleanup retains parser-owned literal punctuation', () => {
  it.each(['&lt;', '&#60;', '\\<'])('keeps decoded unfinished tag evidence (%s)', (opener) => {
    expect(render(`before ${opener}x title="safe" after`)).toBe(
      '<p>before &lt;x title=&quot;safe&quot; after</p>\n',
    );
  });

  it.each(['&lt;', '\\<'])(
    'keeps decoded declaration and processing instruction evidence (%s)',
    (opener) => {
      expect(render(`before ${opener}?pi attr="safe" after`)).toBe(
        '<p>before &lt;?pi attr=&quot;safe&quot; after</p>\n',
      );
      expect(render(`before ${opener}!DOCTYPE x SYSTEM "safe" after`)).toBe(
        '<p>before &lt;!DOCTYPE x SYSTEM &quot;safe&quot; after</p>\n',
      );
    },
  );

  it.each(['&#33;', '\\!'])('does not let a literal bang own a malformed image (%s)', (bang) => {
    const result = render(`before ${bang}[public hint](https://example.invalid after`);
    expect(result).toContain('public hint');
    expect(result).not.toContain('[image removed]');
    expect(result).not.toContain('https://');
  });

  it.each(['&#91;', '\\['])(
    'does not let a literal bracket own a malformed link (%s)',
    (bracket) => {
      const result = render(`before ${bracket}public hint](https://example.invalid after`);
      expect(result).toContain('[public hint]');
      expect(result).toContain('before');
      expect(result).toContain('after');
      expect(result).not.toContain('https://');
    },
  );

  it('still removes actual unfinished tag and malformed image syntax', () => {
    expect(render('before <x title="safe" after')).toBe('<p>before [html removed] after</p>\n');
    expect(render('before ![public hint](https://example.invalid after')).toContain(
      '[image removed]',
    );
  });
});

describe('conservative credential recognition is distinct from syntax ownership', () => {
  it.each(['ghs&#95;', 'ghs\\_'])(
    'redacts encoded credential prefixes in every code form (%s)',
    (prefix) => {
      for (const text of [
        `before \`${prefix}${body}\` after`,
        `before\n\n\`\`\`text\n${prefix}${body}\n\`\`\`\n\nafter`,
        `before\n\n    ${prefix}${body}\n\nafter`,
      ]) {
        const result = render(text);
        expect(result).toContain('[REDACTED]');
        expect(result).not.toContain(body);
        expect(result).toContain('before');
        expect(result).toContain('after');
      }
    },
  );

  it.each(['*', '~', '`'])(
    'conservatively omits unmatched prose representation punctuation (%s)',
    (delimiter) => {
      expect(render(`before g${delimiter}hs_${body} after`)).toBe(
        '<p>before [REDACTED] after</p>\n',
      );
      expect(
        render(`before \`g${delimiter === '`' ? '*' : delimiter}hs_${body}\` after`),
      ).toContain(`g${delimiter === '`' ? '*' : delimiter}hs_`);
    },
  );
});
