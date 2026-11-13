import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const token = 'ghs_123_' + 'v'.repeat(30) + '.' + 'y'.repeat(30) + '.' + 'z'.repeat(30);
const markdown = new MarkdownIt('commonmark');

describe('installation credentials use actual publication parser ownership', () => {
  it.each([
    '![public `<x` detail](https://example.invalid)',
    '![public `<!--` detail](https://example.invalid)',
    '![public `<?pi` detail](https://example.invalid)',
    '![public `<x title="` detail](https://example.invalid)',
    '![public [inner](https://example.invalid/a[b) hint](https://example.invalid)',
    '![public [inner](https://example.invalid/a]b) hint](https://example.invalid)',
  ])('does not let removed image content obscure a credential (%s)', (image) => {
    const input = 'before ' + token.replace('.', image + '.') + ' after';
    expect(markdown.render(input)).toContain('<img ');
    expect(markdown.render(sanitizePublishedText(input))).toBe('<p>before [REDACTED] after</p>\n');
  });

  it('accepts escaped partial backtick runs without throwing', () => {
    const input = 'before ' + '\\' + '``' + ' after';
    expect(() => sanitizePublishedText(input)).not.toThrow();
    const rendered = markdown.render(sanitizePublishedText(input));
    expect(rendered).toContain('before');
    expect(rendered).toContain('after');
  });

  it.each(['`<x`', '`<!--`', '`<?pi`', '`<x title="`'])(
    'does not let literal code claim following source (%s)',
    (code) => {
      const rendered = markdown.render(sanitizePublishedText('before ' + token + code + ' after'));
      expect(rendered).toContain('before [REDACTED]');
      expect(rendered).toContain('after');
      expect(rendered).not.toMatch(/v{20}|y{20}|z{20}/);
    },
  );

  it.each(['![important safe evidence]', '![important safe evidence]ordinary'])(
    'preserves unresolved shortcut image text (%s)',
    (text) => {
      const rendered = markdown.render(sanitizePublishedText('before ' + token + text + ' after'));
      expect(rendered).toContain('before [REDACTED]');
      expect(rendered).toContain('important safe evidence');
      expect(rendered).toContain('after');
      if (text.endsWith('ordinary')) expect(rendered).toContain('ordinary');
    },
  );

  it.each(['\\!', '&#33;', '&excl;'])(
    'preserves decoded literal image punctuation (%s)',
    (bang) => {
      const input =
        'before ' +
        token +
        bang +
        '[public hint][ref] after\n\n[ref]: https://example.invalid retained context';
      const rendered = markdown.render(sanitizePublishedText(input));
      expect(rendered).toContain('public hint');
      expect(rendered).toContain('after');
      expect(rendered).not.toContain('[image removed]');
      expect(rendered).not.toContain('ghs');
    },
  );

  it('does not resolve distinct reference labels while compacting credentials', () => {
    const input =
      '![ghs_' +
      'a'.repeat(20) +
      ' keep this prose]\n\n' +
      '[ghs_' +
      'b'.repeat(20) +
      ' keep this prose]: https://example.invalid';
    const rendered = markdown.render(sanitizePublishedText(input));
    expect(rendered).toContain('keep this prose');
    expect(rendered).not.toContain('ghs');
    expect(rendered).not.toContain('[image removed]');
  });

  it('preserves case-equivalent reference resolution during compaction', () => {
    const input =
      '![ghs_' +
      'a'.repeat(20) +
      ' keep this prose]\n\n' +
      '[GHS_' +
      'A'.repeat(20) +
      ' keep this prose]: https://example.invalid';
    const rendered = markdown.render(sanitizePublishedText(input));
    expect(rendered).toContain('[image removed]');
    expect(rendered).not.toContain('keep this prose');
    expect(rendered).not.toContain('ghs');
  });

  it('does not interpret literal code reference declarations as image authority', () => {
    const input =
      'before ' + token + ' `![public hint][ref]`\n\n' + '`[ref]: https://example.invalid` after';
    const rendered = markdown.render(sanitizePublishedText(input));
    expect(rendered).toContain('![public hint][ref]');
    expect(rendered).toContain('before [REDACTED]');
    expect(rendered).toContain('after');
    expect(rendered).not.toContain('ghs');
  });

  it('does not mask an unrelated short prefix discussion because another token was compacted', () => {
    const rendered = markdown.render(
      sanitizePublishedText('The ghs_ prefix is public; value=' + token),
    );
    expect(rendered).toContain('The ghs_ prefix is public;');
    expect(rendered).toContain('value=[REDACTED]');
    expect(rendered).not.toMatch(/v{20}|y{20}|z{20}/);
  });
});
