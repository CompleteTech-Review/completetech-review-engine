import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const hidden = ['HeadCanary', 'TailCanary', 'InnerCanary', 'LastCanary', 'HiddenTail'];

function expectWithheld(output: string, visible: readonly string[] = []): void {
  for (const canary of hidden) expect(output).not.toContain(canary);
  for (const text of visible) expect(output).toContain(text);
}

describe('exact encoded scalar envelopes after recognized credential headers (#1203)', () => {
  it('withholds the supplied envelope and keeps later paired prose', () => {
    const output = sanitizePublishedText(
      'secret=&quot;HeadCanary " keep=TailCanary words&quot; public &quot; evidence &quot; END &quot;',
    );
    expect(output).toBe('secret=\\[REDACTED\\] public " evidence " END "');
  });

  it.each(['&quot;', '&QUOT;', '&#34;', '&#x22;', '&amp;quot;', '&apos;', '&#39;', '&#x27;'])(
    'closes %s only at the same exact source spelling',
    (quote) => {
      const literal = quote.includes('apos') || quote.includes('39') || quote.includes('27');
      const other = literal ? "'" : '"';
      const output = sanitizePublishedText(
        `secret=${quote}HeadCanary ${other} keep=TailCanary words${quote} public ${quote}evidence${quote} END`,
      );
      expectWithheld(output, ['public', 'evidence', 'END']);
    },
  );

  it.each([
    'api_key: &#34;HeadCanary &quot; TailCanary&#34; keep=evidence END',
    '{"secret": &#39;HeadCanary TailCanary&#39;, "keep": "evidence END"}',
    "'x_token' = &quot;HeadCanary TailCanary&quot; keep=evidence END",
  ])('covers bare and quoted recognized headers: %s', (input) => {
    expectWithheld(sanitizePublishedText(input), ['evidence END']);
  });

  it.each(['\\', '&bsol;', '&#92;', '&#x5c;', '&amp;bsol;'])(
    'treats %s (also before removable controls) as escaping an exact closer',
    (slash) => {
      for (const control of ['', '&#x200b;', '&shy;']) {
        const output = sanitizePublishedText(
          `secret=&quot;HeadCanary ${slash}${control}&quot; TailCanary&quot; keep=evidence END`,
        );
        expectWithheld(output, ['keep=evidence END']);
      }
    },
  );

  it('closes after an escaped escape', () => {
    const output = sanitizePublishedText(
      'secret=&quot;HeadCanary TailCanary\\\\&quot; keep=evidence END',
    );
    expectWithheld(output, ['keep=evidence END']);
  });

  it.each([
    'secret=&quot;HeadCanary, user=TailCanary, token: InnerCanary&quot; keep=evidence END',
    'secret=&quot;HeadCanary "name": "TailCanary", "x": {"y": InnerCanary}&quot; keep=evidence END',
    'secret=&quot;HeadCanary\nuser=TailCanary\n- InnerCanary&quot; keep=evidence END',
    'secret=&quot;HeadCanary keep=&#39;TailCanary&#39; InnerCanary&quot; keep=evidence END',
  ])('withholds nested field-like content as part of the envelope: %s', (input) => {
    expectWithheld(sanitizePublishedText(input), ['keep=evidence END']);
  });

  it.each([
    [
      'secret="HeadCanary &quot; keep=TailCanary words" public " evidence " END "',
      'secret=\\[REDACTED\\] public " evidence " END "',
    ],
    [
      // The existing literal matcher also consumes the adjacent assignment here.
      'secret="HeadCanary TailCanary secret=&quot;InnerCanary&quot; LastCanary" keep=evidence END',
      'secret=\\[REDACTED\\] END',
    ],
    [
      'secret="HeadCanary TailCanary secret=&quot;InnerCanary LastCanary" keep=evidence END',
      'secret=\\[REDACTED\\] END',
    ],
    [
      "secret='HeadCanary &#39; TailCanary' keep=evidence END",
      'secret=\\[REDACTED\\] keep=evidence END',
    ],
    ['password=hunter2 keep=evidence END', 'password=\\[REDACTED\\] keep=evidence END'],
  ])('leaves literal envelopes to the literal matchers: %s', (input, expected) => {
    expect(sanitizePublishedText(input)).toBe(expected);
  });

  it.each([
    'secret=&quot;HeadCanary " TailCanary public " evidence " END',
    'secret=&quot;HeadCanary &#34; TailCanary public &#34; evidence &#34; END',
    'token=&quot;HeadCanary and TailCanary evidence here',
  ])('conservatively withholds the bounded tail without an exact closer: %s', (input) => {
    const output = sanitizePublishedText(input);
    expectWithheld(output);
    expect(output).not.toContain('evidence');
    expect(output).not.toContain('END');
    expect(output).toMatch(/^(?:secret|token)=\\\[REDACTED\\\]$/);
  });

  it.each([
    '"a": "b", api_key = "S3"HiddenTail", user=x &',
    '"a": "b", api_key = &#x22;S3\\"HiddenTail&#x22;, user=bob &amp;',
    '"a": "b", api_key = &#x22;S3\\"HiddenTail&#x22; user=bob &amp;',
  ])('never withholds less than the existing passes: %s', (input) => {
    for (const maxLength of [30, 100, 4000]) {
      expectWithheld(sanitizePublishedText(input, { maxLength }));
    }
  });

  it('does not let a shorter withheld region reveal text past the existing cut', () => {
    const input = `secret=&quot;HeadCanary ${'pad '.repeat(40)}&quot; ${'LaterProse '.repeat(40)}`;
    for (const maxLength of [30, 60, 100, 160]) {
      const output = sanitizePublishedText(input, { maxLength });
      expect(Array.from(output).length).toBeLessThanOrEqual(maxLength);
      expect(output).not.toContain('HeadCanary');
      expect(output).not.toContain('LaterProse');
      expect(output).not.toMatch(/[\uE002\uE003\uE004]/);
    }
    expect(sanitizePublishedText(input, { maxLength: 1000 })).toContain('LaterProse');
  });

  it.each([
    ['postgres://secret=\n&quot;HeadCanary TailCanary&quot;- item', /^- /m],
    ['postgres://secret=\n&quot;HeadCanary TailCanary&quot;+ item', /^\+ /m],
    ['postgres://secret=\n&quot;HeadCanary TailCanary&quot;1. item', /^1\. /m],
    ['postgres://secret=\n&quot;HeadCanary TailCanary&quot;---', /^---$/m],
    ['postgres://secret=\n&quot;HeadCanary TailCanary&quot;===', /^===$/m],
    ['token=secret=\n&quot;HeadCanary TailCanary&quot;- item', /^- /m],
    ['token=foo:secret=\n&quot;HeadCanary TailCanary&quot;1. item', /^1\. /m],
    ['Bearer secret=\n&quot;HeadCanary TailCanary&quot;- item', /^- /m],
    ['token=secret=\n&quot;HeadCanary TailCanary&quot;   - item', /^[ \t]*- /m],
    ['postgres://secret=\n&quot;HeadCanary TailCanary&quot;   1. item', /^[ \t]*1\. /m],
    ['secret=&quot;HeadCanary TailCanary&quot;\n- item', /^- /m],
    ['secret=&quot;HeadCanary TailCanary&quot;\n+ item', /^\+ /m],
    ['secret=&quot;HeadCanary TailCanary&quot;\n1. item', /^1\. /m],
    ['secret=&quot;HeadCanary TailCanary&quot;\n---', /^---$/m],
  ])(
    'preserves line-start Markdown block escapes after withheld regions: %s',
    (input, rawBlock) => {
      const output = sanitizePublishedText(input);
      expectWithheld(output);
      expect(output).not.toMatch(rawBlock);
      expect(output).not.toMatch(/[\uE002\uE003\uE004]/);
      const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
      const blockTypes = md
        .parse(output, {})
        .map((token) => token.type)
        .filter(
          (type) => type !== 'paragraph_open' && type !== 'inline' && type !== 'paragraph_close',
        );
      expect(blockTypes).toEqual([]);
    },
  );

  it('keeps U+2E2E and U+2E30 as ordinary text without disabling envelope protection', () => {
    const output = sanitizePublishedText(
      'a ⸮ b ⸰ c secret=&quot;HeadCanary TailCanary&quot; public',
    );
    expect(output).toBe('a ⸮ b ⸰ c secret=\\[REDACTED\\] public');
    expectWithheld(output, ['⸮', '⸰', 'public']);
  });

  it('strips literal PUA marker code points and still protects encoded envelopes', () => {
    const output = sanitizePublishedText(
      'a \uE002 b \uE003 c secret=&quot;HeadCanary TailCanary&quot; public',
    );
    expectWithheld(output, ['public']);
    expect(output).not.toMatch(/[\uE002\uE003\uE004]/);
  });

  it.each([
    'secret=&quot;HeadCanary &#xE003; TailCanary&quot; public',
    'secret=&quot;HeadCanary &#57347; TailCanary&quot; public',
    'secret=&quot;HeadCanary &#xE002; TailCanary&quot; public',
    'secret=&quot;HeadCanary &#57346; TailCanary&quot; public',
    'secret=&quot;HeadCanary &#x0e003; TailCanary&quot; public',
  ])('fails closed when entity decoding produces an in-band marker code point: %s', (input) => {
    const output = sanitizePublishedText(input);
    expectWithheld(output);
    expect(output).not.toMatch(/[\uE002\uE003\uE004]/);
  });

  it('does not let stray unclosed quotes or non-credential JSON strings bypass protection', () => {
    for (const input of [
      '"unclosed prose secret=&quot;HeadCanary TailCanary&quot; public',
      'secret="HeadCanary secret=&quot;InnerCanary TailCanary&quot; public',
      '{"error": "failed with secret=&quot;HeadCanary TailCanary&quot; while calling api"}',
      'note="hello secret=&quot;HeadCanary TailCanary&quot; public"',
    ]) {
      const output = sanitizePublishedText(input);
      expectWithheld(output);
      expect(output).toMatch(/public|while calling api/);
    }
  });

  it('never introduces structural Markdown blocks or leaks markers across seeded combinations', () => {
    const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
    const structural = new Set([
      'bullet_list_open',
      'ordered_list_open',
      'hr',
      'heading_open',
      'blockquote_open',
      'fence',
      'code_block',
      'html_block',
      'html_inline',
      'link_open',
      'image',
    ]);
    const pieces = [
      'secret=',
      'token:',
      'postgres://secret=',
      'Bearer secret=',
      'token=secret=',
      '&quot;',
      '&#34;',
      '&#x27;',
      '&amp;quot;',
      'HeadCanary',
      'TailCanary',
      '⸮',
      '⸰',
      '&#xE003;',
      '\uE002',
      '\n',
      ' ',
      '  ',
      '- item',
      '+ item',
      '1. item',
      '---',
      '===',
      '> quote',
      '# head',
      'public',
    ];
    let state = 0x1203beef;
    const next = () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return state;
    };
    for (let i = 0; i < 600; i++) {
      const len = 4 + (next() % 10);
      let input = '';
      for (let j = 0; j < len; j++) {
        input += pieces[next() % pieces.length]!;
        if (next() % 3 === 0) input += '\n';
      }
      for (const maxLength of [30, 120, 4000]) {
        const output = sanitizePublishedText(input, { maxLength, singleLine: i % 5 === 0 });
        expect(Array.from(output).length).toBeLessThanOrEqual(maxLength);
        expect(output).not.toMatch(/[\uE002\uE003\uE004]/);
        const tokens = md.parse(output, {});
        for (const token of tokens) {
          if (token.type === 'heading_open' || token.type === 'code_block') continue;
          expect(structural.has(token.type)).toBe(false);
          for (const child of token.children ?? []) {
            expect(structural.has(child.type)).toBe(false);
          }
        }
      }
    }
  });

  it('keeps envelope offsets aligned when a shared code span adds sacrificial trim padding before a ghs_ token', () => {
    const output = sanitizePublishedText(
      '` secret=&quot;HeadCanary " keep=TailCanary&quot; public ghs_12345678901234567890`',
    );
    expect(output).not.toContain('HeadCanary');
    expect(output).not.toContain('TailCanary');
    expect(output).toContain('public');
  });

  it('stays linear on adversarial envelope-heavy input', () => {
    for (const unit of [
      'secret=&quot;a b&quot; ',
      'secret=&quot;&quot;',
      '\\&quot;&#92;&quot;',
      '&amp;&amp;&amp;&amp;&amp;x',
      '*secret=&quot;[a](b) `c`&quot;* ',
      `${'A'.repeat(499)}_secret=&quot;x y&quot; `,
      'postgres://secret=\n&quot;a&quot;- item\n',
      'secret=" secret=\' ',
      'secret=&quot;a &#xE003; b&quot; ',
    ]) {
      const input = `secret=&quot;${unit.repeat(Math.ceil(200_000 / unit.length))}`;
      const start = performance.now();
      const output = sanitizePublishedText(input, { maxLength: 65535 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(Array.from(output).length).toBeLessThanOrEqual(65535);
    }
  });
});
