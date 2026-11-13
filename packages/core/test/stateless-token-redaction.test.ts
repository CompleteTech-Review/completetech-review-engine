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
    ['selectively escaped dots', statelessToken.replaceAll('.', '\\.')],
    ['selectively encoded dots', statelessToken.replaceAll('.', '&#46;')],
    ['selectively hex-encoded dots', statelessToken.replaceAll('.', '&#x2e;')],
    ['escaped trailing hyphen', statelessToken + '\\-'],
    ['escaped trailing underscore', statelessToken + '\\_'],
    ['escaped trailing period', statelessToken + '\\.'],
    ['encoded trailing underscore', statelessToken + '&#95;'],
    ['entity inside a raw body', statelessToken.slice(0, 40) + '&#97;' + statelessToken.slice(41)],
    ['encoded prefix letter', statelessToken.replace('h', '&#104;')],
    ['encoded invisible separator', statelessToken.replace('_123_', '_12&#x200b;3_')],
    ['multi-character entity', 'ghs_123_' + 'a'.repeat(20) + '&fjlig;' + 'b'.repeat(36)],
    ['emphasized body', statelessToken.replace('b'.repeat(180), '**' + 'b'.repeat(180) + '**')],
    ['code body', statelessToken.replace('b'.repeat(180), '`' + 'b'.repeat(180) + '`')],
    ['formatted prefix', statelessToken.replace('ghs', 'g**hs**')],
    ['HTML body', statelessToken.replace('b'.repeat(180), '<em>' + 'b'.repeat(180) + '</em>')],
    [
      'HTML body with quoted attributes',
      statelessToken.replace(
        'b'.repeat(180),
        '<span title="public hint">' + 'b'.repeat(180) + '</span>',
      ),
    ],
    ['HTML prefix', statelessToken.replace('ghs', 'g<span title="public hint">hs</span>')],
    [
      'comment inside body',
      statelessToken.replace('b'.repeat(180), '<!-- ignored -->' + 'b'.repeat(180)),
    ],
    ['legacy installation', 'ghs_' + 'a'.repeat(36)],
    ['legacy twenty-character detection', 'ghs_' + 'a'.repeat(20)],
  ])('redacts the entire %s token and preserves surrounding prose', (_shape, token) => {
    expect(sanitizePublishedText(`before ${token} after`)).toBe('before \\[REDACTED\\] after');
  });

  it.each([
    ['inline code attribute', (token: string) => '`<img title="' + token + '">`'],
    ['fenced code attribute', (token: string) => '```html\n<span title="' + token + '">\n```'],
    ['indented code attribute', (token: string) => '    <img title="' + token + '">'],
    ['inline code comment', (token: string) => '`<!-- ' + token + ' -->`'],
    ['fenced code comment', (token: string) => '```html\n<!-- ' + token + ' -->\n```'],
    [
      'link payload',
      (token: string) =>
        token.replace(/b{20,}/, (payload) => '[' + payload + '](https://example.invalid)'),
    ],
    [
      'link payload and signature',
      (token: string) =>
        token.replace(/b{20,}\.[c]+/, (payload) => '[' + payload + '](https://example.invalid)'),
    ],
    [
      'link with title',
      (token: string) =>
        token.replace(
          /b{20,}/,
          (payload) => '[' + payload + '](https://example.invalid "public hint")',
        ),
    ],
    [
      'link with nested destination',
      (token: string) =>
        token.replace(/b{20,}/, (payload) => '[' + payload + '](https://example.invalid/a_(b))'),
    ],
    [
      'reference link payload',
      (token: string) =>
        token.replace(/b{20,}/, (payload) => '[' + payload + '][public reference]') +
        '\n\n[public reference]: https://example.invalid',
    ],
    [
      'image payload',
      (token: string) =>
        token.replace(/b{20,}/, (payload) => '![' + payload + '](https://example.invalid)'),
    ],
    [
      'image payload with title',
      (token: string) =>
        token.replace(
          /b{20,}/,
          (payload) => '![' + payload + '](https://example.invalid "public hint")',
        ),
    ],
  ])('keeps credentials absent in rendered %s contexts', (_shape, wrap) => {
    for (const token of [statelessToken, 'ghs_' + 'a'.repeat(36)]) {
      const result = sanitizePublishedText(wrap(token));
      const rendered = new MarkdownIt('commonmark').render(result);
      expect(rendered).not.toContain('ghs');
      expect(rendered).not.toMatch(/a{20}|b{20}|c{20}/);
      expect(rendered).toContain('REDACTED');
    }
  });

  it.each([
    ['angle destination with unmatched close', '<https://example.invalid/a)b>'],
    ['angle destination with unmatched open', '<https://example.invalid/a(b>'],
    ['angle destination with quotes', '<https://example.invalid/a"b>'],
    ['apostrophe in destination', "https://example.invalid/a'b"],
    ['quote in destination', 'https://example.invalid/a"b'],
    ['escaped parenthesis', 'https://example.invalid/a\\)b'],
  ])('preserves surrounding prose with %s', (_shape, destination) => {
    const input = statelessToken.replace(
      /b{20,}/,
      (payload) => '[' + payload + '](' + destination + ')',
    );
    const rendered = new MarkdownIt('commonmark').render(
      sanitizePublishedText('before ' + input + ' after'),
    );
    expect(rendered).toBe('<p>before [REDACTED] after</p>\n');
  });

  it.each([
    ['inline image', '![public hint](https://example.invalid)', ''],
    ['punctuated alt', '![public: hint / detail](https://example.invalid)', ''],
    ['formatted alt', '![public **hint**](https://example.invalid)', ''],
    ['code bracket alt', '![public `]` hint](https://example.invalid)', ''],
    ['code link-like alt', '![public `]( hint` detail](https://example.invalid)', ''],
    ['reference image', '![public hint][ref]', '\n\n[ref]: https://example.invalid'],
    ['collapsed reference image', '![public hint][]', '\n\n[public hint]: https://example.invalid'],
  ])('projects a removed %s inserted between token parts', (_shape, image, reference) => {
    const opaque = 'ghs_123_' + 'v'.repeat(30) + '.' + 'y'.repeat(30) + '.' + 'z'.repeat(30);
    for (const split of [opaque.indexOf('.'), opaque.lastIndexOf('.'), 18]) {
      const input =
        'before ' + opaque.slice(0, split) + image + opaque.slice(split) + ' after' + reference;
      const rendered = new MarkdownIt('commonmark').render(sanitizePublishedText(input));
      expect(rendered).toBe('<p>before [REDACTED] after</p>\n');
    }
  });

  it.each(['<!-- ]( -->', '<!-- ][ -->', '<span title="]( ">', '<span title="][ ">'])(
    'does not let link-looking hidden HTML consume safe following prose (%s)',
    (html) => {
      const opaque = 'ghs_123_' + 'v'.repeat(30) + '.' + 'y'.repeat(30) + '.' + 'z'.repeat(30);
      for (const split of [opaque.length, opaque.indexOf('.')]) {
        const input = 'before ' + opaque.slice(0, split) + html + opaque.slice(split) + ' after';
        const rendered = new MarkdownIt('commonmark').render(sanitizePublishedText(input));
        expect(rendered).not.toContain('ghs');
        expect(rendered).not.toMatch(/v{20}|y{20}|z{20}/);
        expect(rendered).toContain('before [REDACTED]');
        expect(rendered).toContain(' after');
      }
    },
  );

  it.each([
    '\\![public hint](https://example.invalid)',
    '\\![public hint][ref]\n\n[ref]: https://example.invalid',
  ])('keeps escaped image markers as visible prose (%s)', (literalImage) => {
    const input = 'before ' + statelessToken + literalImage + ' after';
    const rendered = new MarkdownIt('commonmark').render(sanitizePublishedText(input));
    expect(rendered).toContain('before [REDACTED]');
    expect(rendered).toContain('public hint');
    expect(rendered).toContain('after');
    expect(rendered).not.toContain('ghs');
  });

  it('redacts token labels before the supported LaTeX-style link cleanup', () => {
    const input = statelessToken.replace(
      /b{20,}/,
      (payload) => '\\href{https://example.invalid}{' + payload + '}',
    );
    const rendered = new MarkdownIt('commonmark').render(
      sanitizePublishedText('before ' + input + ' after'),
    );
    expect(rendered).toBe('<p>before [REDACTED] after</p>\n');
  });

  it('does not let an adjacent identifier hide the installation-token prefix', () => {
    expect(sanitizePublishedText(`trace_${statelessToken}`)).toBe('trace\\_\\[REDACTED\\]');
  });

  it.each([
    statelessToken.replaceAll('.', '\\.'),
    statelessToken.replaceAll('.', '&#46;'),
    statelessToken + '\\_',
  ])('masks a genuine token beside an identifier despite mixed representation', (token) => {
    expect(sanitizePublishedText(`prefix_${token}`)).toBe('prefix\\_\\[REDACTED\\]');
  });

  it.each([
    ['safe &amp; ', ' after &fjlig;', '<p>safe &amp; [REDACTED] after fj</p>\n'],
    ['safe\\*literal\\* ', ' tail', '<p>safe*literal* [REDACTED] tail</p>\n'],
    ['😀 &#x1F600; ', ' 🧪', '<p>😀 😀 [REDACTED] 🧪</p>\n'],
    ['A&#x200b;B ', ' tail', '<p>AB [REDACTED] tail</p>\n'],
    ['safe &not-a-reference; ', ' tail', '<p>safe &amp;not-a-reference; [REDACTED] tail</p>\n'],
    [
      '<em title="public > hint">before</em> ',
      ' after',
      '<p>[html removed]before[html removed] [REDACTED] after</p>\n',
    ],
  ])(
    'preserves noncredential output around mapped source spans (%s)',
    (prefix, suffix, expected) => {
      const input = prefix + statelessToken.replaceAll('.', '&#46;') + suffix;
      expect(new MarkdownIt('commonmark').render(sanitizePublishedText(input))).toBe(expected);
    },
  );

  it('maps multiple decoded spans and credentials without losing intervening text', () => {
    const input =
      'start &fjlig; ' +
      statelessToken.replaceAll('.', '\\.') +
      ' | ' +
      statelessToken.replaceAll('_', '&#95;') +
      ' &amp; finish';
    expect(new MarkdownIt('commonmark').render(sanitizePublishedText(input))).toBe(
      '<p>start fj [REDACTED] | [REDACTED] &amp; finish</p>\n',
    );
  });

  it('keeps dense encoded credentials within the existing bounded-input contract', () => {
    const token = 'ghs_123_' + '&#97;'.repeat(20_000) + '.' + 'b'.repeat(180);
    expect(sanitizePublishedText(`before ${token} after`, { maxLength: 65535 })).toBe(
      'before \\[REDACTED\\] after',
    );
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
    statelessToken.replaceAll('.', '\\.'),
    statelessToken.replaceAll('.', '&#46;'),
    statelessToken + '\\_',
    statelessToken.slice(0, 40) + '&#97;' + statelessToken.slice(41),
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

  it('masks a token torn by the raw input boundary before HTML compaction', () => {
    const sanitized = sanitizePublishedText('<!--' + ' '.repeat(980) + '--> ' + statelessToken, {
      maxLength: 64,
    });
    expect(sanitized).toContain('html removed');
    expect(sanitized).toContain('REDACTED');
    expect(sanitized).not.toContain('ghs');
    expect(sanitized).not.toMatch(/a{3}|b{3}|c{3}/);
    expect(Array.from(sanitized).length).toBeLessThanOrEqual(64);
  });

  it.each([500, 4000])(
    'masks the final torn token after earlier redactions at limit %i',
    (maxLength) => {
      const rawLimit = maxLength * 4;
      const preceding = (statelessToken + ' ').repeat(
        Math.floor((rawLimit - 12) / (statelessToken.length + 1)),
      );
      const input = preceding + ' '.repeat(rawLimit - 12 - preceding.length) + statelessToken;
      const sanitized = sanitizePublishedText(input, { maxLength });
      expect(sanitized).toContain('REDACTED');
      expect(sanitized).not.toContain('ghs');
      expect(sanitized).not.toMatch(/a{3}|b{3}|c{3}/);
      expect(Array.from(sanitized).length).toBeLessThanOrEqual(maxLength);
    },
  );

  it('protects an encoded prefix crossing the Markdown parser boundary', () => {
    const input =
      '<!--' + ' '.repeat(4068) + '--> ' + statelessToken.replaceAll('_', '\\_') + ' after';
    const sanitized = sanitizePublishedText(input);
    expect(sanitized).toContain('REDACTED');
    expect(sanitized).toContain('after');
    expect(sanitized).not.toContain('ghs');
    expect(sanitized).not.toMatch(/a{3}|b{3}|c{3}/);
  });

  it('protects a prefix clipped before invisible characters are removed', () => {
    const sanitized = sanitizePublishedText('\u200b'.repeat(1990) + statelessToken, {
      maxLength: 64,
    });
    expect(sanitized).toContain('REDACTED');
    expect(sanitized).not.toContain('ghs');
    expect(sanitized).not.toContain('aa');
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
