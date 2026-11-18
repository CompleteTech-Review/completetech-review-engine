import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const first = 'syntheticfirstvalue';
const second = 'syntheticsecondvalue';

describe('credential name boundaries (#1117)', () => {
  it('protects adjacent values across the bounded-name edge', () => {
    for (const length of [499, 500, 501, 502, 1001, 1101, 4096]) {
      for (const name of [`${'A'.repeat(length)}secret`, `secret${'A'.repeat(length)}`]) {
        for (const key of [name, `"${name}"`, `'${name}'`, `"db/${name}"`]) {
          for (const separator of [',', ';', ', ', ';\n']) {
            for (const delimiter of ['=', ' = ', ':\t']) {
              for (const value of [second, `"${second}"`, `'${second}'`, `["${second}"]`]) {
                for (const previous of [
                  `password=${first}`,
                  `"password"="${first}"`,
                  `'password'='${first}'`,
                ]) {
                  const input = `${previous}${separator}${key}${delimiter}${value} END`;
                  const result = sanitizePublishedText(input, { maxLength: 65535 });
                  expect(result, input).not.toContain(first);
                  expect(result, input).not.toContain(second);
                  expect(result, input).not.toContain('CTRNAME');
                  expect(result, input).toContain('REDACTED');
                }
              }
            }
          }
        }
      }
    }
  }, 20_000);

  it('redacts after decoding delimiters, quotes and private controls', () => {
    const key = `${'A'.repeat(501)}secret`;
    for (const input of [
      `password=${first},${key} = &quot;${second}&quot;`,
      `password=${first},${key} &#61; "${second}"`,
      `password=${first},"${'A'.repeat(501)} secret" &#61; "${second}"`,
      `password=${first},'${'A'.repeat(501)} secret' &#61; "${second}"`,
      `password=${first},${key} = \\"${second}\\"`,
      `password=${first},${key.replace('secret', 'se&#x200b;cret')} = "${second}"`,
      `\`password=${first},${key} = "${second}"\``,
      `\n\n\`\`\`text\npassword=${first},${key} = "${second}"\n\`\`\``,
    ]) {
      for (const maxLength of [31, 1000, 4000, 65535]) {
        const result = sanitizePublishedText(input, { maxLength });
        expect(result, input).not.toContain(first);
        expect(result, input).not.toContain(second);
        expect(result, input).not.toContain('CTRNAME');
      }
    }
  });

  it('redacts complete multiword scalar values across quote encodings and presentation boundaries', () => {
    const tail = 'synthetictailvalue';
    const quotes = ['"', "'", '&quot;', '&apos;', '&#34;', '&#39;', '&#x22;', '&#x27;'];
    for (const length of [0, 499, 500, 501, 502, 1101]) {
      const name = `${'A'.repeat(length)}secret`;
      for (const key of [name, `"${name}"`, `'${name}'`]) {
        for (const quote of quotes) {
          const assignment = `password=${first},${key} = ${quote}${second} ${tail}${quote}, keep=evidence END`;
          for (const input of [
            assignment,
            `**${assignment}**`,
            `\`${assignment}\``,
            `\`\`\`text\n${assignment}\n\`\`\``,
          ]) {
            for (const maxLength of [31, 500, 4000, 65535]) {
              const output = sanitizePublishedText(input, { maxLength });
              expect(output, input).not.toContain(first);
              expect(output, input).not.toContain(second);
              expect(output, input).not.toContain(tail);
              expect(output, input).not.toContain('CTRNAME');
              expect(Array.from(output).length).toBeLessThanOrEqual(maxLength);
              if (maxLength >= 4000) expect(output, input).toContain('keep=evidence END');
            }
          }
        }
      }
    }
  }, 20_000);

  it('recognizes mixed quote encodings and escaped quotes inside complete scalar values', () => {
    for (const [open, close] of [
      ['"', '&quot;'],
      ["'", '&#39;'],
      ['&#34;', '"'],
      ['&apos;', "'"],
      ['&quot;', '&#x22;'],
    ]) {
      for (const name of ['secret', `${'A'.repeat(501)}secret`, `"${'A'.repeat(501)}secret"`]) {
        for (const middle of ['plain', String.raw`\${open}`, `&#92;${open}`, `&#x5c;${open}`]) {
          const input = `password=${first},${name}=${open}${second} ${middle} synthetictailvalue${close} keep=evidence END`;
          const result = sanitizePublishedText(input);
          expect(result, input).not.toContain(first);
          expect(result, input).not.toContain(second);
          expect(result, input).not.toContain('synthetictailvalue');
          expect(result, input).toContain('keep=evidence END');
        }
      }
    }
  });

  it('keeps encoded quote scanning local to credential values', () => {
    for (const [quote, displayed] of [
      ['&quot;', '&amp;quot;'],
      ['&apos;', '&amp;apos;'],
      ['&#034;', '&amp;\\#\u200B034;'],
      ['&#039;', '&amp;\\#\u200B039;'],
      ['&#x022;', '&amp;\\#x022;'],
      ['&#X027;', '&amp;\\#X027;'],
    ]) {
      const input = `secret=${quote}${second} synthetictailvalue${quote}, keep=evidence END`;
      expect(sanitizePublishedText(input)).toBe('secret=\\[REDACTED\\] keep=evidence END');
      const ordinary = `\`keep=${quote}ordinary evidence${quote}\``;
      expect(sanitizePublishedText(ordinary)).toBe(
        `keep=${displayed}ordinary evidence${displayed}`,
      );
    }
    expect(sanitizePublishedText('The &quot;ordinary evidence&quot; remains.')).toBe(
      'The "ordinary evidence" remains.',
    );
  });

  it('redacts an encoded quoted value when the raw input bound cuts off its closing quote', () => {
    const input = `secret=&quot;${second} ${'synthetictailvalue '.repeat(3000)}&quot;`;
    for (const maxLength of [31, 500, 4000]) {
      const result = sanitizePublishedText(input, { maxLength });
      expect(result).not.toContain(second);
      expect(result).not.toContain('synthetictailvalue');
      expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it('withholds assignments embedded inside aliased quoted credential names', () => {
    for (const length of [500, 501, 502, 1101]) {
      for (const quote of ['"', "'"]) {
        for (const delimiter of ['=', ':', '&#61;']) {
          for (const name of [
            `${'A'.repeat(length)}secret password${delimiter}CanaryEmbedded`,
            `secret password${delimiter}CanaryEmbedded ${'A'.repeat(length)}`,
          ]) {
            const result = sanitizePublishedText(`${quote}${name}${quote}=value keep=evidence`);
            expect(result).not.toContain('CanaryEmbedded');
            expect(result).toContain('keep=evidence');
          }
          const ordinary = `db:${'A'.repeat(length)}secret ordinary name`;
          expect(
            sanitizePublishedText(`${quote}${ordinary}${quote}=value keep=evidence`),
          ).toContain(ordinary);
        }
      }
    }
  });

  it('preserves long names and ordinary evidence after complete values', () => {
    const key = `${'A'.repeat(501)}secret`;
    expect(sanitizePublishedText(`${key}="${second}" END`)).toBe(`${key}=\\[REDACTED\\] END`);
    expect(sanitizePublishedText(`"${key}"="${second}", "keep": "evidence"`)).toContain(
      '"keep": "evidence"',
    );
    const ordinary = `ordinary${'A'.repeat(1500)} = evidence`;
    expect(sanitizePublishedText(ordinary)).toBe(ordinary);
    expect(sanitizePublishedText('safe \uE000CTRNAME0\uE001secret text')).not.toContain('\uE000');
  });

  it('keeps long keyword-bearing scalar continuations private without an assignment delimiter', () => {
    const continuation = `${'A'.repeat(501)}secret`;
    for (const input of [
      `password=first,${continuation} END`,
      `password="first",${continuation} END`,
      `password=first,"${continuation}" END`,
      `"password"="first";${continuation} END`,
    ]) {
      expect(sanitizePublishedText(input)).not.toContain(continuation);
    }
  });

  it('retains the one-second resource bound on long keyword-free and overlong-key inputs', () => {
    for (const input of [
      'a'.repeat(200_000),
      `"${'A'.repeat(501)}secret"${' '.repeat(190_000)}`,
      `password=${first},${'A'.repeat(190_000)}secret = "${second}"`,
      `password=${first},secret${'A'.repeat(190_000)} = "${second}"`,
      `secret=&quot;${'&#92;&#34; '.repeat(18_000)}${second}&quot;`,
      `secret=&apos;${'&'.repeat(190_000)}${second}`,
      `secret=&quot;${second} tail&quot;; `.repeat(3000),
    ]) {
      const start = performance.now();
      const result = sanitizePublishedText(input, { maxLength: 65535 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(result).not.toContain(first);
      expect(result).not.toContain(second);
    }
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

describe('encoded escape associations and known token cuts (#1186)', () => {
  const slashes = ['&bsol;', '&#92;', '&#x5c;', '&#X05C;'];
  const controls = ['', '&#x200b;', '&ZeroWidthSpace;', '&#173;'];

  it.each(slashes)('keeps scalar escape state through %s and removed controls', (slash) => {
    for (const [literal, encoded] of [
      ['"', '&quot;'],
      ["'", '&apos;'],
    ]) {
      for (const opener of [literal, encoded]) {
        for (const closer of [literal, encoded]) {
          for (const innerQuote of [literal, encoded]) {
            for (const control of controls) {
              const input = `secret=${opener}ScalarHeadCanary ${slash}${control}${innerQuote}quoted ScalarTailCanary${closer} keep=evidence END`;
              const result = sanitizePublishedText(input);
              expect(result, input).not.toContain('ScalarHeadCanary');
              expect(result, input).not.toContain('ScalarTailCanary');
              expect(result, input).toContain('keep=evidence END');
            }
          }
        }
      }
    }
  });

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

  it('preserves escaped credential-name punctuation across adjacent assignments', () => {
    for (const name of [
      'api\\_key',
      'api\\-key',
      'access\\_key',
      'private\\_key',
      'database\\_url',
    ]) {
      for (const key of [name, `"${name}"`, `'${name}'`]) {
        for (const separator of [',', ';', ', ']) {
          for (const delimiter of [' = ', ': ']) {
            const input = `password=EarlierValueCanary${separator}${key}${delimiter}"EscapedNameCanary NameTailCanary", keep=evidence END`;
            const result = sanitizePublishedText(input);
            for (const canary of ['EarlierValueCanary', 'EscapedNameCanary', 'NameTailCanary']) {
              expect(result, input).not.toContain(canary);
            }
            expect(result, input).not.toContain('CTRNAME');
            expect(result, input).toContain('keep=evidence END');
          }
        }
      }
    }
    expect(sanitizePublishedText('ordinary\\_field = "ordinary evidence" END')).toContain(
      'ordinary evidence',
    );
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
