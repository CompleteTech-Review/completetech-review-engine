import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

describe('literal scalar compatibility and exact encoded envelopes (#1203)', () => {
  it.each([
    'secret="HeadCanary &quot; keep=TailCanary words" public " evidence " END "',
    'secret="HeadCanary &quot; keep=TailCanary words " public " evidence " END "',
    'secret=&quot;HeadCanary " keep=TailCanary words&quot; public &quot; evidence &quot; END &quot;',
  ])('does not borrow a credential closer for later prose: %s', (input) => {
    const output = sanitizePublishedText(input);
    expect(output).not.toContain('HeadCanary');
    expect(output).not.toContain('TailCanary');
    expect(output).toContain('public');
    expect(output).toContain('evidence');
    expect(output).toContain('END');
  });

  it.each(['&quot;', '&#34;', '&#x22;', '&amp;quot;', '&apos;', '&#39;'])(
    'protects the complete exact encoded envelope %s without borrowing later quotes',
    (quote) => {
      const literal = quote === '&apos;' || quote === '&#39;' ? "'" : '"';
      const input = `secret=${quote}HeadCanary ${literal} keep=TailCanary words${quote} public ${quote}evidence${quote} END ${quote}`;
      const output = sanitizePublishedText(input);
      expect(output).not.toContain('HeadCanary');
      expect(output).not.toContain('TailCanary');
      expect(output).toContain('public');
      expect(output).toContain('evidence');
      expect(output).toContain('END');
    },
  );

  it.each(['\\', '&bsol;', '&#92;', '&amp;bsol;'])(
    'retains quote escape state through %s and removable controls',
    (slash) => {
      const output = sanitizePublishedText(
        `secret=&quot;HeadCanary ${slash}&#x200b;&quot; TailCanary&quot; keep=evidence END`,
      );
      expect(output).not.toContain('HeadCanary');
      expect(output).not.toContain('TailCanary');
      expect(output).toContain('keep=evidence END');
    },
  );

  it.each([
    'secret="HeadCanary TailCanary secret=&quot;InnerCanary&quot; LastCanary" keep=evidence END',
    'secret="HeadCanary TailCanary secret=&quot;InnerCanary LastCanary" keep=evidence END',
  ])('leaves inner encoded-looking assignments to the literal envelope: %s', (input) => {
    const output = sanitizePublishedText(input);
    for (const canary of ['HeadCanary', 'TailCanary', 'InnerCanary', 'LastCanary']) {
      expect(output).not.toContain(canary);
    }
    expect(output).toContain('keep=evidence END');
  });

  it.each([
    'secret=&quot;HeadCanary " TailCanary public " evidence " END',
    'secret=&quot;HeadCanary &#34; TailCanary public &#34; evidence &#34; END',
  ])('withholds a bounded tail without a matching source closer: %s', (input) => {
    const output = sanitizePublishedText(input);
    expect(output).not.toContain('HeadCanary');
    expect(output).not.toContain('TailCanary');
    expect(output).not.toContain('evidence');
    expect(output).not.toContain('END');
    expect(output).toContain('REDACTED');
  });
});

describe('stateless installation token presentation boundaries (#1088)', () => {
  const prefix = `ghs_${'A'.repeat(36)}`;
  const tail = 'PayloadCanary_SignatureCanary-TrailingCanary';
  const cases = [
    `${prefix}&#46;${tail}`,
    `${prefix}&period;${tail}`,
    `${prefix}&#x5f;${tail}`,
    `${prefix}&#45;${tail}`,
    `${prefix}\\.${tail}`,
    `${prefix}\\_${tail}`,
    `${prefix}\\-${tail}`,
    `${prefix}**${tail}**`,
    `${prefix}*${tail}*`,
    `${prefix}~~${tail}~~`,
    `${prefix}\`${tail}\``,
    `${prefix}**PayloadCanary**.SignatureCanary-TrailingCanary`,
  ];
  it.each(cases)('keeps the complete raw/decoded token association for %s', (token) => {
    for (const input of [
      token,
      `**${token}**`,
      `\`${token}\``,
      `\n\n\`\`\`text\n${token}\n\`\`\`\n\n`,
    ]) {
      for (const maxLength of [31, 100, 500, 4000]) {
        const result = sanitizePublishedText(`Before ${input}, keep=evidence END`, { maxLength });
        expect(result).not.toContain('PayloadCanary');
        expect(result).not.toContain('SignatureCanary');
        expect(result).not.toContain('TrailingCanary');
        expect(result).not.toContain('AAAA');
        expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
        if (maxLength >= 500) expect(result).toContain('keep=evidence END');
      }
    }
  });

  it('redacts a formatted token tail when the raw bound cuts off its closing marker', () => {
    const input = `${prefix}**${'PayloadCanary'.repeat(1000)}**`;
    for (const maxLength of [31, 100, 500]) {
      const result = sanitizePublishedText(input, { maxLength });
      expect(result).not.toContain('PayloadCanary');
      expect(result).not.toContain('AAAA');
      expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it('protects every raw-cut split of flat span closers and encoded token units', () => {
    for (const maxLength of [100, 500, 4000]) {
      const rawLimit = Math.max(1000, maxLength * 4);
      for (const marker of ['**', '***', '~~', '`'.repeat(2), '`'.repeat(4), '`'.repeat(20)]) {
        for (const unit of [marker, '&#46;', '&#95;', '&#x2e;', '&period;', String.raw`\_`]) {
          for (let split = 0; split < unit.length; split++) {
            const start = `${prefix}${marker}PayloadCanary`;
            const input =
              start + 'X'.repeat(rawLimit - 1 - split - start.length) + unit + `Tail${marker} END`;
            const result = sanitizePublishedText(input, { maxLength });
            expect(result, `${marker}/${unit}/${split}/${maxLength}`).not.toContain(
              'PayloadCanary',
            );
            expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
          }
        }
      }
    }
  });

  it('recognizes complete matching code runs of arbitrary bounded width', () => {
    for (const width of [1, 2, 3, 4, 5, 20, 501]) {
      const ticks = '`'.repeat(width);
      const result = sanitizePublishedText(`${prefix}${ticks}${tail}${ticks}, keep=evidence END`);
      expect(result).not.toContain('PayloadCanary');
      expect(result).not.toContain('SignatureCanary');
      expect(result).toContain('keep=evidence END');
    }
  });

  it.each(['**', '`'.repeat(4), '`'.repeat(20)])(
    'preserves separated prose inside a flat %s span',
    (marker) => {
      for (const separator of [
        ' ',
        ', ',
        '; ',
        ': ',
        '&#32;',
        '&#44;',
        '&colon;',
        String.raw`\;`,
      ]) {
        const suffix = `${separator}ordinary evidence${marker} keep=evidence`;
        const input = `${prefix}${marker}PayloadCanary${suffix}`;
        expect(sanitizePublishedText(input)).toBe(sanitizePublishedText(`[REDACTED]${suffix}`));
      }
    },
  );

  it.each(['\u200b', '\ue000'])('tracks pre-bound cuts after removing %j controls', (control) => {
    for (const maxLength of [100, 500, 4000]) {
      const rawLimit = Math.max(1000, maxLength * 4);
      const input = `${prefix}**PayloadCanary${`X${control}${control}`.repeat(rawLimit)}** END`;
      expect(sanitizePublishedText(input, { maxLength })).not.toContain('PayloadCanary');
      for (const unit of ['**', '&#46;', '&period;']) {
        for (let split = 0; split < unit.length; split++) {
          const start = `${prefix}**PayloadCanary${control.repeat(rawLimit + 1)}`;
          const cut = start + 'X'.repeat(rawLimit * 2 - split - start.length) + unit + 'Tail** END';
          const result = sanitizePublishedText(cut, { maxLength });
          expect(result).not.toContain('PayloadCanary');
          expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
        }
      }
    }
  });

  it('retains actual cut positions when markup decoding reveals the token prefix', () => {
    const encoded = `g&#104;s_${'A'.repeat(36)}**PayloadCanary`;
    for (const [input, maxLength] of [
      [`${encoded}${'X'.repeat(5000)}** END`, 65535],
      [`${encoded}${'X\u200b\u200b'.repeat(1000)}** END`, 100],
      [`g&#104;s_${'A'.repeat(36)}\`\`\`\` PayloadCanary${'X'.repeat(5000)} \`\`\`\` END`, 65535],
    ] as const) {
      const result = sanitizePublishedText(input, { maxLength });
      expect(result).not.toContain('PayloadCanary');
      expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it.each([1, 2, 4, 20])('recognizes normalized code padding at backtick width %i', (width) => {
    const ticks = '`'.repeat(width);
    for (const padding of [' ', '\n']) {
      for (const suffix of ['', 'TrailingCanary']) {
        const input = `${prefix}${ticks}${padding}PayloadCanary${padding}${ticks}${suffix}, keep=evidence`;
        expect(sanitizePublishedText(input)).toBe('\\[REDACTED\\], keep=evidence');
      }
    }
    const cut = `${prefix}${ticks} PayloadCanary${'X\u200b\u200b'.repeat(1000)} ${ticks} END`;
    expect(sanitizePublishedText(cut, { maxLength: 100 })).not.toContain('PayloadCanary');
    for (const prose of ['  ordinary evidence  ', '\tordinary evidence\t', ' ordinary evidence']) {
      const tail = `${ticks}${prose}${ticks}, keep=evidence`;
      expect(sanitizePublishedText(`${prefix}${tail}`)).toBe(
        sanitizePublishedText(`[REDACTED]${tail}`),
      );
    }
  });

  it.each(['!', '?', '/', '(', ')', '@', '&#33;', String.raw`\!`])(
    'preserves punctuation %s after a token in a flat span',
    (punctuation) => {
      for (const marker of ['**', '`'.repeat(4)]) {
        const suffix = `${punctuation} ordinary evidence${marker}, keep=evidence`;
        expect(sanitizePublishedText(`${prefix}${marker}PayloadCanary${suffix}`)).toBe(
          sanitizePublishedText(`[REDACTED]${suffix}`),
        );
      }
    },
  );

  it('keeps long encoded token scans within the existing one-second bound', () => {
    for (const input of [
      `${prefix}${'&#46;PayloadCanary'.repeat(12_000)}`,
      `${prefix}**${'PayloadCanary'.repeat(14_000)}**`,
      `${prefix}**PayloadCanary** `.repeat(3000),
      `${prefix}\` PayloadCanary \`, `.repeat(2000),
    ]) {
      const start = performance.now();
      const result = sanitizePublishedText(input, { maxLength: 65535 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(result).not.toContain('PayloadCanary');
      expect(Array.from(result).length).toBeLessThanOrEqual(65535);
    }
  });
});

describe('installation-token removable control entities (#1186)', () => {
  const entities = ['&#x200b;', '&#8203;', '&ZeroWidthSpace;', '&#xE000;', '&#173;', '&#xFE0F;'];
  const prefix = `ghs_${'A'.repeat(36)}`;
  const tail = 'EntityPayloadCanary_EntitySignatureCanary';
  const ticks = '`'.repeat(4);

  it.each(entities)(
    'redacts removable control entity %s without losing the token tail',
    (entity) => {
      for (const token of [
        `${prefix}${entity}${tail}`,
        `${prefix}**${entity}${tail}**`,
        `${prefix}${ticks}${entity}${tail}${ticks}`,
        `**${prefix}${entity}${tail}**`,
        `\`${prefix}${entity}${tail}\``,
        `${prefix}${entity.repeat(3)}${tail}`,
      ]) {
        const input = `${token}, keep=evidence END`;
        const output = sanitizePublishedText(input);
        expect(output, input).not.toContain('EntityPayloadCanary');
        expect(output, input).not.toContain('EntitySignatureCanary');
        expect(output, input).toContain('REDACTED');
        expect(output, input).toContain('keep=evidence END');
      }
    },
  );

  it.each(entities)('crosses transparent formatting controls encoded as %s', (entity) => {
    for (const marker of ['**', ticks]) {
      const input = `${prefix}${marker}${entity}${marker}${tail}, keep=evidence END`;
      expect(sanitizePublishedText(input), input).toBe('\\[REDACTED\\], keep=evidence END');
    }
  });

  it('does not count removable control entities toward the token body minimum', () => {
    const short = `ghs_${'A'.repeat(19)}`;
    for (const entity of entities) {
      for (const token of [`${short}${entity.repeat(25)}`, `${short}**${entity}**`]) {
        const output = sanitizePublishedText(`${token}, keep=evidence END`);
        expect(output).not.toContain('REDACTED');
        expect(output).toContain('A'.repeat(19));
        expect(output).toContain('keep=evidence END');
      }
    }
  });

  it('keeps visible entity and whitespace boundaries separate from token bodies', () => {
    for (const boundary of ['&times;', '&nbsp;', '&#33;', ' ']) {
      const input = `${prefix}${boundary}ordinary evidence END`;
      expect(sanitizePublishedText(input)).toBe(
        sanitizePublishedText(`[REDACTED]${boundary}ordinary evidence END`),
      );
    }
    for (const entity of entities) {
      expect(sanitizePublishedText(`${prefix}${entity} ordinary evidence END`)).toBe(
        '\\[REDACTED\\] ordinary evidence END',
      );
    }
  });

  it('bounds removable control entity scanning without losing separated evidence', () => {
    const input = `${prefix}${'&#x200b;'.repeat(10000)}${tail}, keep=evidence END`;
    const start = performance.now();
    const output = sanitizePublishedText(input, { maxLength: 65535 });
    expect(performance.now() - start).toBeLessThan(1000);
    expect(output).not.toContain('EntityPayloadCanary');
    expect(output).not.toContain('EntitySignatureCanary');
    expect(output).toContain('keep=evidence END');
  });
});

describe('isolated token regressions from encoded escape associations and known token cuts (#1186)', () => {
  const slashes = ['&bsol;', '&#92;', '&#x5c;', '&#X05C;'];
  const controls = ['', '&#x200b;', '&ZeroWidthSpace;', '&#173;'];

  it.each(slashes)('keeps an encoded token escape %s attached to the prefix', (slash) => {
    for (const length of [19, 20, 36]) {
      for (const punctuation of ['_', '-', '.', '&#95;', '&lowbar;', '&#45;', '&period;']) {
        for (const control of controls) {
          const token = `ghs_${'A'.repeat(length)}${slash}${control}${punctuation}EscapedTokenCanary`;
          for (const input of [token, `**${token}**`, '`'.repeat(4) + token + '`'.repeat(4)]) {
            const result = sanitizePublishedText(`${input}, keep=evidence END`);
            expect(result, input).not.toContain('EscapedTokenCanary');
            expect(result, input).toContain('REDACTED');
            expect(result, input).toContain('keep=evidence END');
          }
        }
      }
    }
  });

  it('does not use escape encoding length to satisfy the token minimum or bridge whitespace', () => {
    for (const slash of slashes) {
      const short = `ghs_${'A'.repeat(18)}${slash}_`;
      expect(sanitizePublishedText(`${short}, keep=evidence END`)).not.toContain('REDACTED');
      const separated = `ghs_${'A'.repeat(20)}${slash} ordinary evidence END`;
      expect(sanitizePublishedText(separated)).toContain('ordinary evidence END');
    }
  });

  it('redacts short retained token fragments only when they intersect a known raw cut', () => {
    for (const maxLength of [31, 100, 500, 1000]) {
      const rawLimit = Math.min(Math.max(maxLength * 4, 1000), 200_000);
      for (const retained of [0, 1, 18, 19]) {
        const prefix = '<!--' + 'X'.repeat(rawLimit - 12 - retained) + '-->';
        const result = sanitizePublishedText(`${prefix}ghs_${'A'.repeat(36)}UnseenTokenCanary`, {
          maxLength,
        });
        expect(result).toContain('REDACTED');
        expect(result).not.toContain('ghs');
        expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
      }
    }
    const short = `ghs_${'A'.repeat(19)}`;
    expect(sanitizePublishedText(short)).not.toContain('REDACTED');
    expect(
      sanitizePublishedText(`${short} ordinary evidence ${'x'.repeat(2000)}`, { maxLength: 100 }),
    ).not.toContain('REDACTED');
  });

  it('keeps a partial encoded escape private at the known raw cut', () => {
    for (const partial of ['&', '&bso', '&#9', '&#x5', '\\']) {
      const prefix = '<!--' + 'X'.repeat(1000 - 12 - 18 - partial.length) + '-->';
      const result = sanitizePublishedText(
        `${prefix}ghs_${'A'.repeat(18)}${partial}TailTokenCanary`,
        { maxLength: 100 },
      );
      expect(result, partial).toContain('REDACTED');
      expect(result, partial).not.toContain('ghs');
    }
  });
});

describe('compound token units at known input cuts (#1186)', () => {
  const tails = [
    ['&bsol;', '&bsol;_PayloadCanary'],
    ['&#92;', '&#92;_PayloadCanary'],
    ['&#x5c;', '&#x5c;&#95;PayloadCanary'],
    ['&bsol;&', '&bsol;&lowbar;PayloadCanary'],
    ['&bsol;&#9', '&bsol;&#95;PayloadCanary'],
    ['\\&#9', '\\&#95;PayloadCanary'],
    ['&bsol;&ZeroWidthSpace;', '&bsol;&ZeroWidthSpace;_PayloadCanary'],
    ['&bsol;&#x200b;&#9', '&bsol;&#x200b;&#95;PayloadCanary'],
    ['*', '*PayloadCanary*'],
    ['**', '**PayloadCanary**'],
    ['***', '***PayloadCanary***'],
    ['~', '~~PayloadCanary~~'],
    ['~~', '~~PayloadCanary~~'],
    ['`', '`PayloadCanary`'],
    ['``', '``PayloadCanary``'],
    ['````', '````PayloadCanary````'],
    ['` ', '` PayloadCanary `'],
    ['``\n', '``\nPayloadCanary\n``'],
    ['**&bsol;', '**&bsol;_PayloadCanary**'],
    ['``&bsol;&#9', '``&bsol;&#95;PayloadCanary``'],
  ];

  it.each(tails)(
    'withholds a short token cut after compound suffix %s',
    (retainedTail, fullTail) => {
      const retained = `ghs_${'A'.repeat(18)}${retainedTail}`;
      const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
      const input = `${comment}ghs_${'A'.repeat(18)}${fullTail}`;
      const result = sanitizePublishedText(input, { maxLength: 100 });
      expect(result, retainedTail).toContain('REDACTED');
      expect(result, retainedTail).not.toContain('ghs');
      expect(result, retainedTail).not.toContain('A'.repeat(18));
      expect(result, retainedTail).not.toContain('PayloadCanary');
      expect(Array.from(result).length).toBeLessThanOrEqual(100);
    },
  );

  it('does not cross a proven visible or whitespace boundary to reach the cutoff', () => {
    for (const boundary of [' ', ',', '&nbsp;', '&times;', '&bsol;word']) {
      const input = `ghs_${'A'.repeat(18)}${boundary}${'ordinary'.repeat(1000)}`;
      expect(sanitizePublishedText(input, { maxLength: 100 })).not.toContain('REDACTED');
    }
  });
});

describe('isolated token regressions from normalization associations before credential redaction (#1186)', () => {
  it.each(['\u200b', '\u00ad', '\u034f', '\ue000', '\u{f0000}'])(
    'keeps literal removable control %j inside a transparent token span',
    (control) => {
      for (const marker of ['*', '**', '***', '~~', '`', '`'.repeat(4)]) {
        for (const prefix of [
          `ghs_${'A'.repeat(36)}`,
          `g${control}hs_${'A'.repeat(36)}`,
          `g&#104;s_${'A'.repeat(36)}`,
          `&#103;hs_${'A'.repeat(36)}`,
          `&#103;&#104;&#115;&#95;${'A'.repeat(36)}`,
        ]) {
          const input = `${prefix}${marker}${control.repeat(3)}${marker}LiteralPayloadCanary, keep=evidence END`;
          const output = sanitizePublishedText(input);
          expect(output, input).not.toContain('LiteralPayloadCanary');
          expect(output, input).toContain('REDACTED');
          expect(output, input).toContain('keep=evidence END');
        }
      }
    },
  );

  it('preserves ordinary evidence and uncut short token lengths with literal controls', () => {
    for (const marker of ['*', '**', '***', '~~', '`', '`'.repeat(4)]) {
      const ordinary = `ordinary${marker}\u200b${marker}evidence END`;
      expect(sanitizePublishedText(ordinary)).toBe(
        sanitizePublishedText(ordinary.replaceAll('\u200b', '')),
      );
      const short = `ghs_${'A'.repeat(19)}${marker}\u200b${marker}`;
      expect(sanitizePublishedText(`${short}, keep=evidence END`)).not.toContain('REDACTED');
      expect(sanitizePublishedText(`${short}, keep=evidence END`)).toContain('keep=evidence END');
    }
  });
});

describe('composed entity and escape token units (#1186)', () => {
  it.each(['\\\\_', '&bsol;&bsol;_', '&amp;bsol;_', '&am&#112;;bsol;_', '&fjlig;', '&amp;#x200b;'])(
    'keeps the full token body associated through %s',
    (unit) => {
      const prefix = `ghs_${'A'.repeat(36)}`;
      for (const token of [
        `${prefix}${unit}ComposedPayloadCanary`,
        `${prefix}**${unit}ComposedPayloadCanary**`,
        `${prefix}\`\`${unit}ComposedPayloadCanary\`\``,
      ]) {
        const output = sanitizePublishedText(`${token}, keep=evidence END`);
        expect(output, token).not.toContain('ComposedPayloadCanary');
        expect(output, token).toContain('REDACTED');
        expect(output, token).toContain('keep=evidence END');
      }
    },
  );

  it('counts decoded characters rather than escape or entity units at the minimum', () => {
    for (const unit of ['\\\\_', '&bsol;&bsol;_', '&amp;bsol;_']) {
      expect(
        sanitizePublishedText(`ghs_${'A'.repeat(18)}${unit}, keep=evidence END`),
      ).not.toContain('REDACTED');
      expect(sanitizePublishedText(`ghs_${'A'.repeat(19)}${unit}, keep=evidence END`)).toContain(
        'REDACTED',
      );
    }
    expect(sanitizePublishedText(`ghs_${'A'.repeat(18)}&fjlig;, keep=evidence END`)).toContain(
      'REDACTED',
    );
    expect(
      sanitizePublishedText(`ghs_${'A'.repeat(19)}&amp;#x200b;, keep=evidence END`),
    ).not.toContain('REDACTED');
  });

  it('retains visible and whitespace boundaries after repeated token escapes', () => {
    for (const boundary of [' ', '&nbsp;', '&amp;nbsp;', '&times;', '&amp;times;']) {
      const result = sanitizePublishedText(
        `ghs_${'A'.repeat(36)}&bsol;&bsol;${boundary}ordinary evidence END`,
      );
      expect(result).toContain('ordinary evidence END');
    }
  });
});

describe('isolated token regressions from normalized header and composed-cut boundaries (#1186)', () => {
  it.each([
    ['&amp;', '&amp;bsol;_PayloadCanary'],
    ['&amp;bso', '&amp;bsol;_PayloadCanary'],
    ['&amp;#9', '&amp;#95;PayloadCanary'],
    ['&am&#112;', '&am&#112;;bsol;_PayloadCanary'],
    ['&am&#112;;bso', '&am&#112;;bsol;_PayloadCanary'],
    ['&bsol;&amp;#9', '&bsol;&amp;#95;PayloadCanary'],
    ['**&amp;bso', '**&amp;bsol;_PayloadCanary**'],
  ])('retains actual cutoff association inside composed unit %s', (partial, whole) => {
    const retained = `ghs_${'A'.repeat(18)}${partial}`;
    const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
    const output = sanitizePublishedText(`${comment}ghs_${'A'.repeat(18)}${whole}`, {
      maxLength: 100,
    });
    expect(output, partial).toContain('REDACTED');
    expect(output, partial).not.toContain('ghs');
    expect(output, partial).not.toContain('A'.repeat(18));
    expect(output, partial).not.toContain('PayloadCanary');
    expect(Array.from(output).length).toBeLessThanOrEqual(100);
  });
});

describe('source cutoff boundaries before Markdown removal (#1186)', () => {
  it.each([' '.repeat(4100), '\n'.repeat(4100), '\n\n[x]: /' + 'x'.repeat(4100)])(
    'preserves uncut short shapes before removed trailing material %#',
    (tail) => {
      for (const length of [0, 1, 18, 19]) {
        for (const marker of ['', '`', '**']) {
          const token = `ghs_${'A'.repeat(length)}`;
          for (const maxLength of [100, 65535]) {
            const output = sanitizePublishedText(`${marker}${token}${marker}${tail}`, {
              maxLength,
            });
            expect(output, `${length}/${marker}/${maxLength}`).not.toContain('REDACTED');
            expect(output).toContain('ghs');
            expect(output).toContain('A'.repeat(length));
          }
        }
      }
    },
  );
});

describe('cutoffs inside unfinished inner entity units (#1186)', () => {
  it.each(['&am&', '&am&#', '&am&#1', '&am&#11', '&am&#112'])(
    'withholds the retained token when an inner unit ends at %s',
    (partial) => {
      for (const marker of ['', '**', '``']) {
        const retained = `ghs_${'A'.repeat(18)}${marker}${partial}`;
        const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
        const token = `ghs_${'A'.repeat(18)}${marker}&am&#112;;bsol;_PayloadCanary${marker}`;
        const output = sanitizePublishedText(`${comment}${token}`, { maxLength: 100 });
        expect(output, partial).toContain('REDACTED');
        expect(output, partial).not.toContain('ghs');
        expect(output, partial).not.toContain('A'.repeat(18));
        expect(output, partial).not.toContain('PayloadCanary');
        expect(Array.from(output).length).toBeLessThanOrEqual(100);
      }
    },
  );

  it('preserves short shapes separated from the incomplete inner entity', () => {
    for (const separator of [' ', ',', ';', '&nbsp;']) {
      const retained = `ghs_${'A'.repeat(18)}${separator}&am&#11`;
      const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
      const output = sanitizePublishedText(`${comment}${retained}2;;bsol;_ordinary`, {
        maxLength: 100,
      });
      expect(output, separator).not.toContain('REDACTED');
      expect(output, separator).toContain('A'.repeat(18));
    }
  });
});

describe('literal punctuation within flat code token spans (#1186)', () => {
  it.each([1, 2, 4])('preserves ordinary text after a longer inner backtick run (%i)', (width) => {
    const outer = '`'.repeat(width);
    const inner = '`'.repeat(width + 1);
    const input = `ghs_${'A'.repeat(36)}${outer}PayloadCanary${inner}ordinary evidence${outer} keep=evidence END`;
    const output = sanitizePublishedText(input);
    expect(output).not.toContain('PayloadCanary');
    expect(output).not.toContain('A'.repeat(36));
    expect(output).toContain('ordinary evidence');
    expect(output).toContain('keep=evidence END');
  });
});
