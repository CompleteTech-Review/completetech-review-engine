import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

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
        // The rest of a paired code span stays code instead of leaving a stray closer.
        const kept = marker.startsWith('`') ? marker : '';
        expect(sanitizePublishedText(input)).toBe(
          sanitizePublishedText(`[REDACTED]${kept}${suffix}`),
        );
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
        const kept = marker.startsWith('`') ? marker : '';
        expect(sanitizePublishedText(`${prefix}${marker}PayloadCanary${suffix}`)).toBe(
          sanitizePublishedText(`[REDACTED]${kept}${suffix}`),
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

describe('installation tokens adjacent to underscore emphasis (#1202 review)', () => {
  const body = 'A1b2C3d4E5f6G7h8I9j0K1l2M3';
  it.each([
    `_ghs_${body}_ tail`,
    `__ghs_${body}__ tail`,
    `a _ghs_${body}._ tail`,
    `\\_ghs_${body}\\_ tail`,
    `x _&#103;hs_${body}_ tail`,
    `_gh&#115;_${body}_ tail`,
    `**_ghs_${body}_** tail`,
    `my_ghs_${body} tail`,
  ])('redacts the complete token body in %s', (input) => {
    const output = sanitizePublishedText(input);
    expect(output).toContain('REDACTED');
    expect(output).not.toContain(body.slice(0, 8));
    expect(output).not.toContain(body.slice(-8));
    expect(output).toContain('tail');
  });

  it('redacts an underscore-wrapped token whose closer is removed by the raw bound', () => {
    for (const maxLength of [100, 500]) {
      const rawLimit = Math.max(1000, maxLength * 4);
      for (const opener of ['_', '__']) {
        const start = `${opener}ghs_PayloadCanary`;
        for (let overflow = -2; overflow <= 2; overflow++) {
          const input = start + 'X'.repeat(rawLimit - start.length + overflow) + `${opener} END`;
          const result = sanitizePublishedText(input, { maxLength });
          expect(result, `${opener}/${overflow}/${maxLength}`).not.toContain('PayloadCanary');
          expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
        }
      }
    }
  });

  it('keeps short underscore-wrapped shapes and ordinary snake_case prose', () => {
    expect(sanitizePublishedText('_ghs_short_ and foo_bar ok')).toBe(
      String.raw`\_ghs\_short\_ and foo\_bar ok`,
    );
  });
});

describe('known cuts inside padded code closers (#1202 review)', () => {
  // maxLength 100 gives a 1,000-character raw bound and a 2,000-unit pre-bound slice.
  const maxLength = 100;
  const cases = [1, 2, 4].flatMap((width) => [' ', '\n'].map((pad) => [width, pad] as const));

  const leaked = (output: string): boolean =>
    /AAAA|Sec|BBBB/.test(output) || /ghs\\?_(?!\\?\[)/.test(output);

  it.each(cases)(
    'withholds a short token prefix when the raw cut retains closing padding (width %i, pad %j)',
    (width, pad) => {
      const ticks = '`'.repeat(width);
      const tail = `ghs_AAAA${ticks}${pad}Sec${pad}${ticks}${'B'.repeat(20)} END`;
      // Sweep every raw cut position from just before the prefix to the end of the tail.
      for (let n = 1000 - 8 - tail.length - 2; n <= 1000 - 8 + 2; n++) {
        const input = `x<!--${'X'.repeat(n)}-->${tail}`;
        const output = sanitizePublishedText(input, { maxLength });
        expect(leaked(output), `${n}: ${JSON.stringify(output)}`).toBe(false);
      }
    },
  );

  it.each(cases)(
    'withholds a short token prefix when the pre-bound cut retains closing padding (width %i, pad %j)',
    (width, pad) => {
      const ticks = '`'.repeat(width);
      const tail = `ghs_AAAA${ticks}${pad}Sec${pad}${ticks}${'B'.repeat(20)} END`;
      // Removed controls keep the pre-bound slice cut at 2,000 UTF-16 units.
      for (let n = 2000 - 2 - tail.length - 2; n <= 2000 - 2 + 2; n++) {
        const input = `x ${'​'.repeat(n)}${tail}`;
        const output = sanitizePublishedText(input, { maxLength });
        expect(leaked(output), `${n}: ${JSON.stringify(output)}`).toBe(false);
      }
    },
  );

  it.each([1, 2, 4])('keeps uncut short code-adjacent shapes readable (width %i)', (width) => {
    const ticks = '`'.repeat(width);
    const output = sanitizePublishedText(`ghs_AAAA${ticks} Sec ${ticks} END`);
    expect(output).toContain('AAAA');
    expect(output).toContain('END');
  });
});

describe('control-only span witnesses and the raw bound (#1202 review)', () => {
  // Publication removes these controls before any other processing, so an input
  // without a token must publish exactly as its control-free spelling does.
  const withoutControls = (input: string): string => input.replace(/[\u200b\u00ad\u2060]/g, '');

  it('does not let control-only span witnesses consume the raw limit', () => {
    const input = `*\u200b* http://e.co/${'a'.repeat(959)} ghp_Ab3dE6gH9jK2mN5pQ8sTVw`;
    const output = sanitizePublishedText(input, { maxLength: 100 });
    expect(output).toBe(String.raw`\*\* \[link removed\] \[REDACTED\]…`);
    expect(output).not.toContain('Ab3dE6');
  });

  it.each([
    ['`\u200b``\n\u0000'.repeat(400), { singleLine: true, maxLength: 100 }, ' …'],
    ['\u00ad***'.repeat(332), { maxLength: 30 }, ''],
  ] as const)('publishes reviewer no-token repro %# as before', (input, options, expected) => {
    expect(sanitizePublishedText(input, options)).toBe(expected);
  });

  it('keeps no-token output identical near the raw limit with control-only spans', () => {
    const spans = [
      '*\u200b*',
      '**\u00ad**',
      '***\u2060***',
      '~~\u200b~~',
      '`\u200b`',
      '``\u00ad``',
    ];
    for (const maxLength of [100, 500]) {
      const rawLimit = Math.max(1000, maxLength * 4);
      for (const span of spans) {
        for (const body of ['password=hunter2 ', 'token: "abc def" ', 'see http://e.co/ ']) {
          const head = `${span} ${span}<!--`;
          const tail = `-->${body}zzzz ${span} tail`;
          // The comment consumes raw input; the cut text near rawLimit stays visible.
          for (let n = rawLimit - head.length - tail.length - 4; n <= rawLimit - head.length; n++) {
            const input = `${head}${'X'.repeat(n)}${tail}`;
            expect(
              sanitizePublishedText(input, { maxLength }),
              `${JSON.stringify(span)}/${body}/${n}/${maxLength}`,
            ).toBe(sanitizePublishedText(withoutControls(input), { maxLength }));
          }
        }
      }
    }
  });
});

describe('installation tokens at the real end of input (#1202 review)', () => {
  const body = 'Zq7Xw2Lp9Rt4Vb6Nm3Kc8Jd';
  const canary = 'Yy5Uu1Oo0Ii';
  it.each([
    `\`ghs_${body}\`${canary}`,
    `**ghs_${body}**${canary}`,
    `~~ghs_${body}~~${canary}`,
    `_ghs_${body}_${canary}`,
    `ghs_${body}**${canary}`,
    `ghs_${body}~~${canary}`,
    `ghs_${body}\`${canary}`,
    `ghs_${body}_${canary}`,
  ])('keeps the complete trailing body private for %s', (token) => {
    for (const suffix of ['', ' now', '\n']) {
      for (const options of [{}, { singleLine: true }, { maxLength: 100 }]) {
        const output = sanitizePublishedText(`x ${token}${suffix}`, options);
        expect(output, `${JSON.stringify(suffix)}/${JSON.stringify(options)}`).not.toContain(
          canary,
        );
        expect(output).not.toContain(body);
        expect(output).toContain(String.raw`\[REDACTED\]`);
      }
    }
  });

  it('associates a full continuation after a short formatted prefix at the end', () => {
    const output = sanitizePublishedText(`x **ghs_Zq7**${body}`);
    expect(output).toBe(String.raw`x \*\*\[REDACTED\]`);
  });

  it('removes the code opener whose closer the redacted token consumed', () => {
    for (const suffix of [' now', '']) {
      expect(sanitizePublishedText(`see \`ghs_${body}\`T${suffix}`)).toBe(
        String.raw`see \[REDACTED\]` + suffix,
      );
    }
    // An unrelated earlier code span keeps its own delimiters.
    expect(sanitizePublishedText(`\`a\` \`ghs_${body}\` now`)).toBe(String.raw`a \[REDACTED\] now`);
  });
});

describe('composed entity token prefixes (#1202 review)', () => {
  const body = 'Zq7Xw2Lp9Rt4Vb6Nm3Kc8Jd';
  it.each([
    '&amp;#103;hs_',
    '&#x26;#103;hs_',
    '&#38;#x67;hs_',
    '&am&#112;;#103;hs_',
    '&#38;#103;&#38;#104;s_',
    'gh&#38;#x73;&#x5f;',
  ])('redacts a token whose prefix is spelled %s', (spelling) => {
    for (const suffix of [' now', '']) {
      const output = sanitizePublishedText(`see ${spelling}${body}${suffix}`);
      expect(output).toBe(String.raw`see \[REDACTED\]` + suffix);
    }
  });

  it('keeps a composed prefix private when the raw bound cuts its body', () => {
    const tail = `&amp;#103;hs_${body}${body} END`;
    for (let n = 1000 - 8 - tail.length - 2; n <= 1000 - 8 + 2; n++) {
      // The comment consumes raw input but is removed before the display bound.
      const output = sanitizePublishedText(`x<!--${'X'.repeat(n)}-->${tail}`, { maxLength: 100 });
      expect(output, String(n)).not.toMatch(/Zq|hs\\_/);
    }
  });
});

describe('code-span closers are never reused as later openers (#1202 review)', () => {
  const token = 'ghs_QZXJKVQZXJKVQZXJKVQZXJKV';
  it.each([
    [
      `Found \`${token}\` and \`ghp_x\` in \`config.ts\`.`,
      String.raw`Found \[REDACTED\] and ghp\_x in config.ts.`,
    ],
    [`use \`${token}\` then \`npm test\` ok`, String.raw`use \[REDACTED\] then npm test ok`],
    [`Found \`${token}\` here and \`x\`.`, String.raw`Found \[REDACTED\] here and x.`],
    [
      `The token \`${token}\` is exposed.\n\nRun \`npm test\` now.`,
      'The token \\[REDACTED\\] is exposed.\nRun npm test now.',
    ],
    [`Found \`${token}\`\n- \`x\` item`, 'Found \\[REDACTED\\]\n\\- x item'],
    [`\`\`${token}\`\` then \`\`npm test\`\` ok`, String.raw`\[REDACTED\] then npm test ok`],
    // A token inside, not at the start of, a span: its closer is not an opener either.
    [`x \`see ${token}\` more \`x\` y`, String.raw`x see \[REDACTED\] more x y`],
    // CommonMark pairing restarts at block boundaries and skips escaped backticks.
    [`a \` b\n\nFound \`${token}\` and \`x\` y`, 'a \\` b\nFound \\[REDACTED\\] and x y'],
    [`\\\` Found \`${token}\` and \`x\` y`, String.raw`\` Found \[REDACTED\] and x y`],
  ])('preserves the prose after a complete code-wrapped token in %j', (input, expected) => {
    expect(sanitizePublishedText(input)).toBe(expected);
    expect(sanitizePublishedText(input, { singleLine: true })).toBe(expected.replace(/\n+/g, ' '));
  });

  it.each([
    [
      `Found **${token}** and **x** here.`,
      String.raw`Found \*\*\[REDACTED\]\*\* and \*\*x\*\* here.`,
    ],
    [
      `Found ~~${token}~~ and ~~x~~ here.`,
      String.raw`Found \~\~\[REDACTED\]\~\~ and \~\~x\~\~ here.`,
    ],
    [`Found *${token}* and *x* here.`, String.raw`Found \*\[REDACTED\]\* and \*x\* here.`],
    // `_` is a token-body character, so the underscore closer belongs to the token.
    [`Found _${token}_ and _x_ here.`, String.raw`Found \_\[REDACTED\] and \_x\_ here.`],
    [`Found **${token}**\n\n**x** here.`, 'Found \\*\\*\\[REDACTED\\]\\*\\*\n\\*\\*x\\*\\* here.'],
  ])('preserves the prose after a complete emphasis-wrapped token in %j', (input, expected) => {
    expect(sanitizePublishedText(input)).toBe(expected);
  });

  it('keeps a body tail after the enclosing closer private and the later prose intact', () => {
    expect(sanitizePublishedText(`\`${token}\`tail and \`x\` y`)).toBe(
      String.raw`\[REDACTED\] and x y`,
    );
    expect(sanitizePublishedText(`\`see ${token}\`tail more \`x\` y`)).toBe(
      String.raw`see \[REDACTED\] more x y`,
    );
    expect(sanitizePublishedText(`\`${token} ${token}\`tail \`x\` y`)).toBe(
      String.raw`\[REDACTED\] \[REDACTED\] x y`,
    );
  });

  it('keeps the rest of a following span delimited when only its first word joins', () => {
    for (const span of ['`code with space`', '` code with space `']) {
      expect(sanitizePublishedText(`${token}${span} text`)).toBe(
        String.raw`\[REDACTED\] with space text`,
      );
    }
    expect(sanitizePublishedText(`${token}\`\`code \`with\` space\`\` text`)).toBe(
      String.raw`\[REDACTED\] \`with\` space text`,
    );
    // Emphasis is unchanged: whether the absorbed marker opened a span is unknown.
    expect(sanitizePublishedText(`${token}**bold words** text`)).toBe(
      String.raw`\[REDACTED\] words\*\* text`,
    );
  });
});

describe('padded code spans enclosing installation tokens (#1202 review)', () => {
  const token = `ghs_${'A'.repeat(24)}`;
  // Newline-padded wide runs can form blocks; test only confirmed inline forms.
  const cases = [1, 2, 4, 20].flatMap((width) =>
    (width < 3 ? [' ', '\n'] : [' ']).map((pad) => [width, pad] as const),
  );

  it.each([1, 2, 4, 20])('pairs complete spans within their actual block (%i)', (width) => {
    const ticks = '`'.repeat(width);
    for (const boundary of [
      '\n# ',
      '\n- ',
      '\n> ',
      '\n---\n',
      '\n\n| one | two |\n| --- | --- |\n| plain | ',
    ]) {
      const input = `Earlier ${ticks} stuff${boundary}${ticks} ${token} ${ticks}BlockTailCanary, keep=evidence`;
      const output = sanitizePublishedText(input);
      expect(output, input).not.toContain('BlockTailCanary');
      expect(output).not.toContain('AAAA');
      expect(output).toContain('REDACTED');
      expect(output).toContain('keep=evidence');
    }
  });

  it.each([1, 2])(
    'recognizes enclosing padding across container continuation lines (%i)',
    (width) => {
      const ticks = '`'.repeat(width);
      for (const [first, continuation] of [
        ['> ', '> '],
        ['- ', '  '],
        ['> > ', '> > '],
        ['> - ', '>   '],
        ['- > ', '  > '],
      ]) {
        for (const leading of [' ', `\n${continuation}`]) {
          for (const earlier of ['', 'earlier evidence ']) {
            const input = `${first}${ticks}${leading}${earlier}${token}\n${continuation}${ticks}ContainerTailCanary, keep=evidence`;
            const output = sanitizePublishedText(input);
            expect(output, input).not.toContain('ContainerTailCanary');
            expect(output).not.toContain('AAAA');
            expect(output).toContain('REDACTED');
            expect(output).toContain('keep=evidence');
            if (earlier) expect(output).toContain('earlier evidence');
          }
        }
        const separated = `${first}${ticks} ${token}\n${continuation} ${ticks}ordinary evidence`;
        expect(sanitizePublishedText(separated), separated).toContain('ordinary evidence');
      }
    },
  );

  it.each([1, 2])('retains flat spans across container continuation padding (%i)', (width) => {
    const ticks = '`'.repeat(width);
    for (const [first, continuation] of [
      ['> ', '> '],
      ['- ', '  '],
    ]) {
      const input = `${first}${token}${ticks}\n${continuation}PayloadCanary\n${continuation}${ticks}ContainerTailCanary, keep=evidence`;
      const output = sanitizePublishedText(input);
      expect(output, input).not.toContain('PayloadCanary');
      expect(output).not.toContain('ContainerTailCanary');
      expect(output).not.toContain('AAAA');
      expect(output).toContain('keep=evidence');
    }
  });

  it.each([1, 2].flatMap((width) => ['raw', 'pre-bound'].map((bound) => [width, bound] as const)))(
    'withholds cut token fragments inside container continuation prefixes (%i, %s)',
    (width, bound) => {
      const ticks = '`'.repeat(width);
      for (const [first, continuation] of [
        ['> ', '> '],
        ['- ', '  '],
        ['  > ', '  > '],
        ['- > ', '  > '],
        ['1. > ', '   > '],
        ['> > ', '> > '],
        ['> - > ', '>   > '],
      ]) {
        for (const begin of [
          `${first}${ticks} ghs_AAAA`,
          `${first}ghs_AAAA${ticks}\n${continuation}Sec`,
        ]) {
          const closing = `\n${continuation}${ticks}`;
          for (let cut = 0; cut <= closing.length; cut++) {
            const retained = `\n\n${begin}${closing.slice(0, cut)}`;
            const rest = closing.slice(cut) + 'B'.repeat(24) + ' END';
            const input =
              bound === 'raw'
                ? `x<!--${'X'.repeat(999 - 8 - retained.length)}-->${retained}${rest}`
                : `x ${'\u200b'.repeat(2000 - 2 - retained.length)}${retained}${rest}`;
            const output = sanitizePublishedText(input, { maxLength: 100 });
            expect(output, `${bound}/${width}/${JSON.stringify(retained)}`).not.toMatch(
              /AAAA|Sec|BBBB/,
            );
            expect(output).toContain('REDACTED');
          }
        }
        const retained = `\n\n${first}${ticks} ghs_AAAA\n${continuation} `;
        const rest = ticks + 'B'.repeat(24) + ' END';
        const input =
          bound === 'raw'
            ? `x<!--${'X'.repeat(999 - 8 - retained.length)}-->${retained}${rest}`
            : `x ${'\u200b'.repeat(2000 - 2 - retained.length)}${retained}${rest}`;
        expect(sanitizePublishedText(input, { maxLength: 100 }), retained).toContain('AAAA');
      }
    },
  );

  it.each(cases)('retains a tail after the enclosing closer (%i, %j)', (width, pad) => {
    const ticks = '`'.repeat(width);
    for (const earlier of ['', 'earlier evidence ', ' earlier evidence  ', `${token}, earlier `]) {
      for (const suffix of ['', ', keep=evidence END']) {
        const input = `Before ${ticks}${pad}${earlier}${token}${pad}${ticks}PayloadCanary${suffix}`;
        const kept = earlier.replace(token, '[REDACTED]');
        for (const options of [{}, { maxLength: 100 }, { singleLine: true }]) {
          expect(sanitizePublishedText(input, options), input).toBe(
            sanitizePublishedText(`Before ${kept}[REDACTED]${suffix}`, options),
          );
        }
      }
    }
  });

  it.each(cases)('keeps real separators and short shapes (%i, %j)', (width, pad) => {
    const ticks = '`'.repeat(width);
    for (const [leading, trailing] of [
      [pad, pad + pad],
      ['', pad],
      [pad, '\t'],
    ] as const) {
      const input = `Before ${ticks}${leading}${token}${trailing}${ticks}ordinary evidence END`;
      const expected = `Before ${ticks}${leading}[REDACTED]${trailing}${ticks}ordinary evidence END`;
      expect(sanitizePublishedText(input), input).toBe(sanitizePublishedText(expected));
    }
    for (const bodyLength of [0, 1, 18, 19, 20]) {
      const short = `ghs_${'A'.repeat(bodyLength)}`;
      for (const tail of ['', 'Z']) {
        const input = `Before ${ticks}${pad}${short}${pad}${ticks}${tail}, keep=evidence`;
        const expected = bodyLength + tail.length >= 20 ? '[REDACTED]' : short + tail;
        expect(sanitizePublishedText(input), input).toBe(
          sanitizePublishedText(`Before ${expected}, keep=evidence`),
        );
      }
    }
  });

  it('keeps escaped openers and literal inner delimiters separate', () => {
    for (const input of [
      'Before \\` ' + token + ' `ordinary evidence',
      'Before `` ' + token + ' `ordinary evidence `` END',
    ]) {
      expect(sanitizePublishedText(input)).toBe(
        sanitizePublishedText(input.replace(token, '[REDACTED]')),
      );
    }
  });

  it('preserves earlier literal markup and multiple redactions in the trimmed span', () => {
    for (const earlier of ['*literal* ', '`literal` ', `${token}, ${token}, *literal* `]) {
      const input = `Before \`\` ${earlier}${token} \`\`PayloadCanary, keep=evidence`;
      const expected = input.replaceAll(token, '[REDACTED]').replace('PayloadCanary', '');
      expect(sanitizePublishedText(input)).toBe(sanitizePublishedText(expected));
    }
  });
});

describe('source cuts inside padded enclosing code closers (#1202 review)', () => {
  const cases = [1, 2, 4, 20].flatMap((width) =>
    (width < 3 ? [' ', '\n'] : [' ']).flatMap((pad) =>
      ['raw', 'pre-bound'].map((bound) => [width, pad, bound] as const),
    ),
  );

  const atCut = (
    retained: string,
    continuation: string,
    bound: string,
    maxLength = 100,
  ): string => {
    const rawLimit = Math.max(1000, maxLength * 4);
    return bound === 'raw'
      ? `x<!--${'X'.repeat(rawLimit - 1 - retained.length - 8)}-->${retained}${continuation}`
      : `x ${'\u200b'.repeat(rawLimit * 2 - retained.length - 2)}${retained}${continuation}`;
  };

  it.each(['raw', 'pre-bound'])(
    'does not pair a clipped closer with an unrelated earlier run at a %s cut',
    (bound) => {
      for (const width of [2, 4, 20]) {
        const ticks = '`'.repeat(width);
        for (let split = 1; split < width; split++) {
          const earlier = `${'`'.repeat(split)}incidental `;
          const retained = `Before ${earlier}${ticks} ghs_ShortCanary ${ticks.slice(0, split)}`;
          const continuation = `${ticks.slice(split)}PayloadCanary`;
          const output = sanitizePublishedText(atCut(retained, continuation, bound, 500), {
            maxLength: 500,
          });
          expect(output, `${bound}/${width}/${split}`).not.toContain('ShortCanary');
          expect(output).toContain('REDACTED');
        }
      }
    },
  );

  it.each(['raw', 'pre-bound'])(
    'does not borrow an unfinished opener across an actual block at a %s cut',
    (bound) => {
      for (const retained of [
        'Before ` earlier\n# Heading\nghs_ShortCanary ',
        'Before ` earlier\n- ghs_ShortCanary ',
        'Before ` earlier\n> ghs_ShortCanary ',
        '\n\n| one | two |\n| --- | --- |\n| ` earlier | ghs_ShortCanary ',
      ]) {
        const output = sanitizePublishedText(atCut(retained, 'ordinary evidence END', bound), {
          maxLength: 100,
        });
        expect(output, retained).toContain('ShortCanary');
        expect(output).not.toContain('REDACTED');
      }
    },
  );

  it.each(['raw', 'pre-bound'])(
    'retains a genuine unfinished span inside a nested block or table cell at a %s cut',
    (bound) => {
      for (const lead of [
        '> Before ',
        '- Before ',
        '# Before ',
        '\n\n| one | two |\n| --- | --- |\n| plain | ',
        '\n\n| one | two |\n| --- | --- |\n| plain | a\\|b ',
      ]) {
        const retained = `${lead}\`\` ghs_ShortCanary \``;
        const output = sanitizePublishedText(atCut(retained, '`PayloadCanary', bound), {
          maxLength: 100,
        });
        expect(output, lead).not.toContain('ShortCanary');
        expect(output).toContain('REDACTED');
      }
    },
  );

  it.each(cases)(
    'withholds short tokens at the actual %s / %j / %s closer cut',
    (width, pad, bound) => {
      const ticks = '`'.repeat(width);
      for (let split = 0; split < width; split++) {
        const retained = `Before ${ticks}${pad}ghs_AAAAA${pad}${ticks.slice(0, split)}`;
        const continuation = `${ticks.slice(split)}TailCanaryMoreThanTwentyChars, END`;
        const output = sanitizePublishedText(atCut(retained, continuation, bound), {
          maxLength: 100,
        });
        expect(output, `${bound}/${width}/${JSON.stringify(pad)}/${split}`).toContain('REDACTED');
        expect(output).not.toContain('AAAAA');
        expect(output).not.toContain('ghs');
        expect(output).toContain('Before');
        expect(Array.from(output).length).toBeLessThanOrEqual(100);
      }
    },
  );

  it.each(cases)(
    'preserves real separators before the actual %s / %j / %s cut',
    (width, pad, bound) => {
      const ticks = '`'.repeat(width);
      for (const [leading, separator] of [
        [pad, pad + pad],
        [pad, '\t'],
        [pad, ', '],
        ['', ' '],
      ]) {
        for (let split = 0; split < width; split++) {
          const retained = `Before ${ticks}${leading}ghs_AAAAA${separator}${ticks.slice(0, split)}`;
          const continuation = `${ticks.slice(split)}ordinary evidence, END`;
          const output = sanitizePublishedText(atCut(retained, continuation, bound), {
            maxLength: 100,
          });
          expect(output).not.toContain('REDACTED');
          expect(output).toContain('AAAAA');
          expect(output).toContain('Before');
        }
      }
    },
  );

  it('does not invent a cut at complete short forms or ordinary unclosed spans', () => {
    for (const input of [
      'Before `` ghs_AAAAA ',
      'Before `` ghs_AAAAA `',
      'Before `` ghs_AAAAA `` END',
      'Before \\` ghs_AAAAA ',
    ]) {
      const output = sanitizePublishedText(input, { maxLength: 100 });
      expect(output).not.toContain('REDACTED');
      expect(output).toContain('AAAAA');
    }
  });

  it.each(['raw', 'pre-bound'])('does not borrow an unrelated opener at a %s cut', (bound) => {
    for (const retained of [
      'Before \\` ghs_AAAAA ',
      'Before ` earlier\n\nghs_AAAAA ',
      'Before ` earlier ` ghs_AAAAA ',
      'Before ghs_AAAAA ',
    ]) {
      const output = sanitizePublishedText(atCut(retained, 'ordinary evidence END', bound), {
        maxLength: 100,
      });
      expect(output).not.toContain('REDACTED');
      expect(output).toContain('AAAAA');
    }
  });
});
