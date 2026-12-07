import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/index.js';

const SYNTHETIC_GHS_BODY = '9876543210_app_token_payload_signature';
const SYNTHETIC_GHP_BODY = 'AbCdEfGhIjKlMnOpQrStUvWxYz1234';
const SYNTHETIC_PAT_BODY = '11ABCDEFG_0123456789abcdefghij';
const SYNTHETIC_AKIA_BODY = 'IOSFODNN7EXAMPLE';
const SYNTHETIC_SLACK_BODY = '1234567890-abcdef1234';

describe('sanitizer security bundle (#1241, #1224, #1218, #1117, #1186, #1088, #1108)', () => {
  describe('no internal placeholder leaks across nested quotes (#1241)', () => {
    it.each([
      '\'password="secret":LEAK_VALUE\'',
      '"password=\'secret\':LEAK_VALUE"',
      '\'a="password":"LEAK_ONE", "token":"LEAK_TWO"\': "LEAK_THREE"',
      `"${'A'.repeat(505)}secret": 'token="LEAK_FOUR"'`,
      `'${'B'.repeat(505)}password': "secret='LEAK_FIVE'"`,
      '\uE000CTRQK0\uE001 password="LEAK_SIX" \uE000CTRNAME0\uE001secret',
    ])('never leaves internal placeholders or leaks values: %s', (input) => {
      const output = sanitizePublishedText(input);
      expect(output).not.toMatch(/[\uE000-\uE004]/);
      expect(output).not.toContain('CTRQK');
      expect(output).not.toContain('CTRNAME');
      expect(output).not.toContain('LEAK_');
    });

    it('never leaks internal markers across 2,000 seeded nested-quote combinations', () => {
      const pieces = [
        '"password":',
        "'secret':",
        '"api_key"=',
        "'token'=",
        'password=',
        'secret:',
        '"',
        "'",
        ',',
        ';',
        ' ',
        'VAL_CANARY',
        'se&#99;ret=',
        '**secret** =',
        'A'.repeat(505) + 'secret=',
        '\uE000CTRQK0\uE001',
        '\uE000CTRNAME0\uE001',
        '&quot;',
        '&apos;',
      ];
      let state = 0x1241cafe;
      const next = () => {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return state;
      };
      for (let i = 0; i < 2000; i++) {
        const len = 3 + (next() % 7);
        let input = '';
        for (let j = 0; j < len; j++) input += pieces[next() % pieces.length]!;
        const output = sanitizePublishedText(input, { maxLength: 500 });
        expect(Array.from(output).length).toBeLessThanOrEqual(500);
        expect(output).not.toMatch(/[\uE000-\uE004]/);
        expect(output).not.toContain('CTRQK');
        expect(output).not.toContain('CTRNAME');
      }
    });
  });

  describe('full Unicode Default_Ignorable_Code_Point removal (#1224)', () => {
    const ignorableSamples: readonly [string, number][] = [
      ['Hangul Choseong Filler', 0x115f],
      ['Hangul Jungseong Filler', 0x1160],
      ['Khmer Vowel Inherent Aq', 0x17b4],
      ['Khmer Vowel Inherent Aa', 0x17b5],
      ['Mongolian Free Variation Selector Four', 0x180f],
      ['Halfwidth Hangul Filler', 0xffa0],
      ['Unassigned Default Ignorable Specials Start', 0xfff0],
      ['Unassigned Default Ignorable Specials End', 0xfff8],
      ['Shorthand Format Letter Overlap', 0x1bca0],
      ['Shorthand Format Up Step', 0x1bca3],
      ['Musical Symbol Begin Beam', 0x1d173],
      ['Musical Symbol End Phrase', 0x1d17a],
      ['Language Tag', 0xe0001],
      ['Tag Latin Small Letter A', 0xe0061],
      ['Cancel Tag', 0xe007f],
      ['Unassigned Plane 14 Ignorable Start', 0xe0080],
      ['Variation Selector-17', 0xe0100],
      ['Variation Selector-256', 0xe01ef],
      ['Unassigned Plane 14 Ignorable Supplement Start', 0xe01f0],
      ['Unassigned Plane 14 Ignorable Supplement End', 0xe0fff],
    ];

    it.each(ignorableSamples)(
      'strips literal and entity-encoded %s (U+%s) inside tokens and keys',
      (_label, codePoint) => {
        const ch = String.fromCodePoint(codePoint);
        const hex = `&#x${codePoint.toString(16)};`;
        const dec = `&#${codePoint};`;
        for (const sep of [ch, hex, dec]) {
          const ghs = sanitizePublishedText(`gh${sep}s_${SYNTHETIC_GHS_BODY}`);
          expect(ghs).toBe('\\[REDACTED\\]');
          expect(ghs).not.toContain(ch);

          const ghp = sanitizePublishedText(`gh${sep}p_${SYNTHETIC_GHP_BODY}`);
          expect(ghp).toBe('\\[REDACTED\\]');

          const pat = sanitizePublishedText(`github_${sep}pat_${SYNTHETIC_PAT_BODY}`);
          expect(pat).toBe('\\[REDACTED\\]');

          const akia = sanitizePublishedText(`AK${sep}IA${SYNTHETIC_AKIA_BODY}`);
          expect(akia).toBe('\\[REDACTED\\]');

          const slack = sanitizePublishedText(`xox${sep}b-${SYNTHETIC_SLACK_BODY}`);
          expect(slack).toBe('\\[REDACTED\\]');

          const assign = sanitizePublishedText(`sec${sep}ret=TOP_SECRET_VALUE public`);
          expect(assign).not.toContain('TOP_SECRET_VALUE');
          expect(assign).not.toContain(ch);
          expect(assign).toContain('public');
        }
      },
    );

    it('covers every Unicode Default_Ignorable_Code_Point (assigned and unassigned) known to the runtime', () => {
      const anyIgnorable = /^\p{Default_Ignorable_Code_Point}$/u;
      const missing: string[] = [];
      for (let cp = 0; cp <= 0x10ffff; cp++) {
        if (cp >= 0xd800 && cp <= 0xdfff) continue;
        const ch = String.fromCodePoint(cp);
        if (!anyIgnorable.test(ch)) continue;
        const out = sanitizePublishedText(`a${ch}b`);
        if (out !== 'ab') {
          missing.push(`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
        }
      }
      expect(missing).toEqual([]);
    });
  });

  describe('shared flat-span recognizer for ghs_ prefix and legacy token shapes (#1218)', () => {
    it.each([
      `**ghs**_${SYNTHETIC_GHS_BODY}`,
      `gh*s*_${SYNTHETIC_GHS_BODY}`,
      `*g*hs_${SYNTHETIC_GHS_BODY}`,
      `ghs*_*${SYNTHETIC_GHS_BODY}`,
      `~~ghs~~_${SYNTHETIC_GHS_BODY}`,
      `\`ghs\`_${SYNTHETIC_GHS_BODY}`,
      `\`g\`hs_${SYNTHETIC_GHS_BODY}`,
    ])('redacts formatting-split ghs_ prefix: %s', (input) => {
      const output = sanitizePublishedText(`lead ${input} tail`);
      expect(output).not.toContain('9876543210');
      expect(output).not.toContain('signature');
      expect(output).toContain('lead');
      expect(output).toContain('tail');
    });

    it.each([
      `**ghp**_${SYNTHETIC_GHP_BODY}`,
      `gh*p*_${SYNTHETIC_GHP_BODY}`,
      `ghp_${SYNTHETIC_GHP_BODY.slice(0, 10)}**${SYNTHETIC_GHP_BODY.slice(10)}**`,
      `gho_\`${SYNTHETIC_GHP_BODY.slice(0, 12)}\`${SYNTHETIC_GHP_BODY.slice(12)}`,
      `~~ghu~~_${SYNTHETIC_GHP_BODY}`,
      `gh*r*_${SYNTHETIC_GHP_BODY.slice(0, 8)}*${SYNTHETIC_GHP_BODY.slice(8)}*`,
      `**github_pat**_${SYNTHETIC_PAT_BODY}`,
      `github_*pat*_${SYNTHETIC_PAT_BODY.slice(0, 10)}~~${SYNTHETIC_PAT_BODY.slice(10)}~~`,
      `**AKIA**${SYNTHETIC_AKIA_BODY}`,
      `AK*IA*${SYNTHETIC_AKIA_BODY}`,
      `AKIA**${SYNTHETIC_AKIA_BODY.slice(0, 8)}**${SYNTHETIC_AKIA_BODY.slice(8)}`,
      `\`AKIA\`${SYNTHETIC_AKIA_BODY}`,
      `**xoxb**-${SYNTHETIC_SLACK_BODY}`,
      `xox*a*-${SYNTHETIC_SLACK_BODY}`,
      `xoxp-\`${SYNTHETIC_SLACK_BODY.slice(0, 10)}\`${SYNTHETIC_SLACK_BODY.slice(10)}`,
      `xoxr-**${SYNTHETIC_SLACK_BODY.slice(0, 6)}**${SYNTHETIC_SLACK_BODY.slice(6)}`,
      `~~xoxs~~-${SYNTHETIC_SLACK_BODY}`,
    ])('redacts formatting-split legacy token shape: %s', (input) => {
      const output = sanitizePublishedText(`prefix ${input} suffix`);
      expect(output).toContain('\\[REDACTED\\]');
      expect(output).not.toContain('AbCdEfGh');
      expect(output).not.toContain('11ABCDEFG');
      expect(output).not.toContain('IOSFODNN7');
      expect(output).not.toContain('abcdef1234');
      expect(output).toContain('prefix');
      expect(output).toContain('suffix');
    });

    it.each([
      ['**ghp**_short', 'short'],
      ['**ghs**_short', 'short'],
      ['**AKIA** short', 'short'],
      [`**AKIA**${SYNTHETIC_AKIA_BODY}X`, 'EXAMPLE'],
      ['**xoxb**-short', 'short'],
      ['ordinary **github** docs', 'github'],
    ])('preserves prose and non-matching shape controls: %s', (input, expected) => {
      const output = sanitizePublishedText(input);
      expect(output).toContain(expected);
      expect(output).not.toContain('REDACTED');
    });
  });

  describe('overlong, encoded, formatted keys, encoded delimiters, and quote monotonicity (#1117, #1186)', () => {
    it.each([500, 501, 700])('redacts bare overlong key at flank length %i', (flank) => {
      const input = `password=one,${'A'.repeat(flank)}secret = "SECRET_TWO" public`;
      const output = sanitizePublishedText(input);
      expect(output).not.toContain('one');
      expect(output).not.toContain('SECRET_TWO');
      expect(output).toContain('public');
    });

    it.each([500, 501, 700])(
      'redacts quoted overlong key with interior spaces/suffix at length %i',
      (flank) => {
        const input = `password=one, "${'A'.repeat(flank)} my/secret key" extra = "SECRET_TWO" public`;
        const output = sanitizePublishedText(input);
        expect(output).not.toContain('one');
        expect(output).not.toContain('SECRET_TWO');
        expect(output).toContain('public');
      },
    );

    it.each([
      'password=one,se&#99;ret="SECRET_TWO" public',
      'password=one,api&lowbar;key="SECRET_TWO" public',
      'password=one,se&amp;#99;ret="SECRET_TWO" public',
      'password=one,"db/se&#99;ret": "SECRET_TWO" public',
      'password=one,api\\_key="SECRET_TWO" public',
      'password=one,**secret** = "SECRET_TWO" public',
      '**secret** = "SECRET_TWO" public',
      '**api_key* = SECRET_TWO public',
      `***${'a'.repeat(510)}api_key** = SECRET_TWO public`,
      `\`\`${'a'.repeat(510)}api_key\` = SECRET_TWO public`,
      '**foo***secret* = SECRET_TWO public',
      'lead ~~~secret~~ = SECRET_TWO public',
      'secret &#61; &quot;SECRET_TWO&quot; public',
      'password=one,secret&#61;"SECRET_TWO" public',
      'password=one,secret&equals;"SECRET_TWO" public',
      'password=one,secret&#58;"SECRET_TWO" public',
      '<!-- comment --> se&#99;ret=SECRET_TWO public',
      '<!-- comment --> api&lowbar;key=SECRET_TWO public',
      '<!-- comment --> secret&#61;SECRET_TWO public',
      '<!-- comment --> "db/se&#99;ret": "SECRET_TWO" public',
      `${'A'.repeat(501)}secret=&quot;SECRET_ONE " SECRET_TWO&quot; public`,
      `${'A'.repeat(501)}secret&#61;&quot;SECRET_ONE " SECRET_TWO&quot; public`,
    ])('redacts encoded/escaped/formatted keys and encoded delimiters: %s', (input) => {
      const output = sanitizePublishedText(input);
      expect(output).not.toContain('SECRET_ONE');
      expect(output).not.toContain('SECRET_TWO');
      expect(output).toContain('public');
    });

    it('keeps redaction monotonic when an unmatched quote appears earlier (#1186)', () => {
      const withoutStray = sanitizePublishedText(
        'password="SECRET_ONE", secret="SECRET_TWO" public',
      );
      const withStray = sanitizePublishedText(
        'intro "unclosed prose\npassword="SECRET_ONE", secret="SECRET_TWO" public',
      );
      const withSameLineStray = sanitizePublishedText(
        '"unclosed prefix password="SECRET_ONE", secret="SECRET_TWO" public',
      );
      for (const output of [withoutStray, withStray, withSameLineStray]) {
        expect(output).not.toContain('SECRET_ONE');
        expect(output).not.toContain('SECRET_TWO');
        expect(output).toContain('public');
      }
    });
  });

  describe('parser-owned removed markup continuations and hidden ghs_ bodies (#1088, ADR 0011)', () => {
    it('implements accepted ADR 0011 on the canonical example', () => {
      const output = sanitizePublishedText(
        '<!--password=--><span title="private"> "ordinary evidence" SENTINEL',
      );
      expect(output).not.toContain('ordinary evidence');
      expect(output).not.toContain('private');
      expect(output).toContain('\\[REDACTED\\]');
      expect(output).toContain('SENTINEL');
    });

    it.each([
      ['<span data-password=""> "ordinary evidence" SENTINEL', 'ordinary evidence'],
      ['<span data-password="closed"> "ordinary evidence" SENTINEL', 'ordinary evidence'],
      ['<!--password=-->https://example.com "ordinary evidence" SENTINEL', 'ordinary evidence'],
      ['<!--password=-->user@example.com "ordinary evidence" SENTINEL', 'ordinary evidence'],
      [
        'x <!--password=--> <https://example.com> "ordinary evidence" SENTINEL',
        'ordinary evidence',
      ],
      ['x <!--password=--> <user@example.com> "ordinary evidence" SENTINEL', 'ordinary evidence'],
      [
        'x <!--password=--> [label](https://example.com) "ordinary evidence" SENTINEL',
        'ordinary evidence',
      ],
    ])(
      'preserves unrelated evidence for closed attributes and whole URL/email slots: %s',
      (input, retained) => {
        const output = sanitizePublishedText(input);
        expect(output).toContain(retained);
        expect(output).toContain('SENTINEL');
      },
    );

    it.each([
      '<!--password=-->SECRET_CONT SENTINEL',
      '<i a="password=">SECRET_CONT SENTINEL',
      '[lead <b title="password=" SECRET_CONT](https://a.test) SENTINEL',
      '![password=](https://example.com/a.png)SECRET_CONT SENTINEL',
      '![password=](https://example.com/a.png) SECRET_CONT SENTINEL',
      '\\href{https://example.com/a?password=}{}SECRET_CONT SENTINEL',
      '\\href{https://example.com/a?password=}{} SECRET_CONT SENTINEL',
      '\\href{password=}{} SECRET_CONT SENTINEL',
      `${'A'.repeat(501)}<!--password=-->SECRET_CONT SENTINEL`,
      `${'A'.repeat(501)}<i a="password=">SECRET_CONT SENTINEL`,
      `${'A'.repeat(501)}![password=](https://example.com/a.png) SECRET_CONT SENTINEL`,
      `${'A'.repeat(501)}\\href{password=}{} SECRET_CONT SENTINEL`,
      '<!--Bearer -->SECRET_CONT SENTINEL',
      '<!--Bearer -->\nSECRET_CONT SENTINEL',
      '<!--B&#101;arer -->SECRET_CONT SENTINEL',
      '<!--Bearer -->&#65;SECRET_CONT SENTINEL',
      '<i a="Bearer ">SECRET_CONT SENTINEL',
      '![Bearer ](https://example.com/a.png) SECRET_CONT SENTINEL',
      '\\href{Bearer }{} SECRET_CONT SENTINEL',
    ])('redacts pending assignment and Bearer continuations across removed owners: %s', (input) => {
      const output = sanitizePublishedText(input);
      expect(output).not.toContain('SECRET_CONT');
      expect(output).toContain('\\[REDACTED\\]');
      expect(output).toContain('SENTINEL');
    });

    it.each([
      'ghs_12345<!--6789012345-->67890 SENTINEL',
      'ghs_12345<i a="6789012345">67890 SENTINEL',
      'ghs_12345![6789012345](https://example.com/a.png)67890 SENTINEL',
      'ghs_12345\\href{6789012345}{}67890 SENTINEL',
    ])(
      'redacts visible ghs_ fragments bridged by hidden removed-owner token bodies: %s',
      (input) => {
        const output = sanitizePublishedText(input);
        expect(output).toBe('\\[REDACTED\\] SENTINEL');
      },
    );

    it('retains inline unfinished-tag pending-assignment removals alongside co-located links (ADR 0011)', () => {
      const trailingUnclosedLink = sanitizePublishedText(
        '<b title="password=" SECRETVALUE999 [x](https://a.test',
      );
      expect(trailingUnclosedLink).not.toContain('SECRETVALUE999');
      expect(trailingUnclosedLink).toContain('\\[html removed\\]');
      expect(trailingUnclosedLink).toContain('\\[REDACTED\\]');
      expect(trailingUnclosedLink).toContain('\\[link removed\\]');

      const trailingClosedLink = sanitizePublishedText(
        '<b title="password=" SECRETVALUE999 [x](https://a.test)\nSENTINEL',
      );
      expect(trailingClosedLink).not.toContain('SECRETVALUE999');
      expect(trailingClosedLink).toContain('\\[html removed\\]');
      expect(trailingClosedLink).toContain('\\[REDACTED\\]');
      expect(trailingClosedLink).toContain('SENTINEL');

      const leadingClosedLink = sanitizePublishedText(
        '[x](https://a.test) <b title="password=" SECRETVALUE999',
      );
      expect(leadingClosedLink).not.toContain('SECRETVALUE999');
      expect(leadingClosedLink).toContain('\\[html removed\\]');
      expect(leadingClosedLink).toContain('\\[link removed\\]');

      const leadingUnclosedLink = sanitizePublishedText(
        '[x](https://a.test <b title="password=" SECRETVALUE999',
      );
      expect(leadingUnclosedLink).not.toContain('SECRETVALUE999');
      expect(leadingUnclosedLink).toContain('\\[link removed\\]');
    });

    it('preserves short ghs_ prose control without hidden body fragments', () => {
      expect(sanitizePublishedText('ghs_123_short SENTINEL')).toBe('ghs\\_123\\_short SENTINEL');
    });

    it('keeps encoded scalar envelopes aligned with removed-owner continuations and code-wrapped tokens', () => {
      const preceding = sanitizePublishedText(
        'secret=&quot;ENV_HEAD " keep=ENV_TAIL&quot; <!--password=-->CONT_SECRET SENTINEL',
      );
      expect(preceding).not.toContain('ENV_HEAD');
      expect(preceding).not.toContain('ENV_TAIL');
      expect(preceding).not.toContain('CONT_SECRET');
      expect(preceding).toContain('SENTINEL');

      const enclosing = sanitizePublishedText(
        'secret=&quot;ENV_HEAD <!--password=--> ENV_TAIL&quot; SENTINEL',
      );
      expect(enclosing).not.toContain('ENV_HEAD');
      expect(enclosing).not.toContain('ENV_TAIL');
      expect(enclosing).toContain('SENTINEL');

      const sharedCodeAndEmphasis = sanitizePublishedText(
        `\` secret=&quot;ENV_HEAD " keep=ENV_TAIL&quot; public **ghs**_${SYNTHETIC_GHS_BODY}\``,
      );
      expect(sharedCodeAndEmphasis).not.toContain('ENV_HEAD');
      expect(sharedCodeAndEmphasis).not.toContain('ENV_TAIL');
      expect(sharedCodeAndEmphasis).not.toContain('9876543210');
      expect(sharedCodeAndEmphasis).toContain('public');
    });
  });

  describe('strictly linear performance on 200k adversarial inputs (#1108)', () => {
    it.each([
      ['plain 200k', 'a'.repeat(200_000)],
      ['multi-delimiter comma chain', `password=1,${'a,'.repeat(99_990)}b=2`],
      ['comma chain ending in secret', `password=1,${'a,'.repeat(99_990)}secret=2`],
      ['alternating comma/colon pairs', `${'a,'.repeat(500)}:${'b,'.repeat(500)}`.repeat(100)],
      ['dense HTML tag quote closers', `<${'a="secret=">'.repeat(15_000)}`],
      ['dense image alt closers', `![${'secret=]('.repeat(15_000)})`],
      ['dense href closers', `\\href{${'secret=}{}'.repeat(15_000)}`],
      [
        'long backtick run before long word (12 KB)',
        `${'`'.repeat(6000)}${'a'.repeat(6000)} token:x`,
      ],
      [
        'very long backtick run before long word (100 KB)',
        `${'`'.repeat(50_000)}${'a'.repeat(50_000)} token:x`,
      ],
      ['long backslash run before assignment', `${'\\'.repeat(100_000)}x token:y`],
      [
        'nested balanced href pending-assignment objects',
        `${'\\href{password=}{}{'.repeat(4000)}${'}'.repeat(4000)}`,
      ],
      ['unclosed href pending-assignment objects', '\\href{password=}{}{'.repeat(4000)],
      ['repeated ghs_ prefixes with hidden comments', 'ghs_123<!--45-->'.repeat(250)],
    ])('completes %s well under 1000ms', (_label, input) => {
      const start = performance.now();
      const output = sanitizePublishedText(input, { maxLength: 65535 });
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(1000);
      expect(Array.from(output).length).toBeLessThanOrEqual(65535);
      expect(output).not.toMatch(/[\uE000-\uE004]/);
    });
  });
});
