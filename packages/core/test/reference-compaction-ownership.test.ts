import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const parser = new MarkdownIt('commonmark');
const secret = 'ghs_' + 'a'.repeat(24);
const hasImage = (input: string) => parser.render(input).includes('<img');
const output = (input: string) => sanitizePublishedText(input, { maxLength: 65535 });

describe('reference ownership before credential compaction', () => {
  it.each(['shortcut', 'collapsed', 'explicit'])(
    '%s respects the definition length boundary',
    (form) => {
      for (const length of [999, 1000]) {
        const label = secret + 'x'.repeat(length - secret.length - 9) + ' EVIDENCE';
        const image =
          form === 'shortcut'
            ? `![${label}]`
            : form === 'collapsed'
              ? `![${label}][]`
              : `![alt][${label}]`;
        const input = `${image}\n\n[${label}]: https://example.test`;
        expect(hasImage(input)).toBe(length === 999);
        const result = output(input);
        expect(result).not.toContain(secret);
        if (length === 1000) {
          expect(result).not.toContain('image removed');
          expect(result).toContain('EVIDENCE');
        } else expect(result).toContain('image removed');
      }
    },
  );

  it('does not resolve an explicit image against an over-limit definition', () => {
    const label = secret + 'x'.repeat(980);
    const input = `![EVIDENCE][${label}]\n\n[${label}]: https://example.test`;
    expect(hasImage(input)).toBe(false);
    expect(output(input)).toContain('EVIDENCE');
    expect(output(input)).not.toContain('image removed');
  });

  it('does not match a short explicit label to a different over-limit definition', () => {
    const long = 'ghs_' + 'a'.repeat(1000);
    const input = `![EVIDENCE][${secret}]\n\n[${long}]: https://example.test`;
    expect(hasImage(input)).toBe(false);
    expect(output(input)).toContain('EVIDENCE');
    expect(output(input)).not.toContain('image removed');
    expect(output(input)).not.toContain(secret);
  });

  it('reports omission when protected runs exceed the parser budget', () => {
    const label = 'ghs_' + 'a'.repeat(4500);
    const result = output(`![${label} EVIDENCE]\n\n[${label}]: https://example.test`);
    expect(result).toContain('content omitted');
    expect(result).not.toContain('a'.repeat(24));
  });

  it.each([
    [secret, 'ghs_' + '&#97;'.repeat(24)],
    [secret + '\\_', secret + '_'],
  ])('keeps distinct raw reference spellings distinct', (raw, different) => {
    const input = `before ![${raw} EVIDENCE] after\n\n[${different} EVIDENCE]: https://example.test`;
    expect(hasImage(input)).toBe(false);
    expect(output(input)).toContain('EVIDENCE');
    expect(output(input)).not.toContain('image removed');
    expect(output(input)).not.toContain(secret);
  });

  it.each([secret, secret.toUpperCase(), 'ghs_' + '&#97;'.repeat(24), secret + '\\_'])(
    'preserves matching raw and case-equivalent labels: %s',
    (label) => {
      const input = `![${label} EVIDENCE]\n\n[${label.toUpperCase()} EVIDENCE]: https://example.test`;
      expect(hasImage(input)).toBe(true);
      expect(output(input)).toContain('image removed');
      expect(output(input)).not.toContain(secret);
    },
  );
});
