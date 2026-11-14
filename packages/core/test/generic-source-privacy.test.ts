import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/index.js';

const secret = 'syntheticSecretTail9';
const clean = (text: string): string => text.replace(/[\\\u200b-\u200d\u2060\ufeff]/g, '');

describe('generic privacy through actual parser source transport', () => {
  it.each([
    `safe ${secret}\n\n<!--password=-->${secret} SENTINEL`,
    `> - password=${secret}\n> - safe ${secret} SENTINEL`,
    `# password=${secret}\n\nsafe ${secret} SENTINEL`,
    `password=${secret}\n===\n\nsafe ${secret} SENTINEL`,
    `| password=${secret} | safe |\n| --- | --- |\n| ${secret} | escaped\\|pipe SENTINEL |`,
    `\tpassword=${secret}\n\tsafe ${secret} SENTINEL`,
    `\n~~~text\npassword=${secret}\n~~~\nsafe ${secret} SENTINEL`,
    `\` password=${secret} \` safe ${secret} SENTINEL`,
    `[password=${secret}](x) safe ${secret} SENTINEL`,
  ])('maps repeated identical text to its own source occurrence: %s', (text) => {
    const result = clean(sanitizePublishedText(text));
    expect(result.split(secret)).toHaveLength(2);
    expect(result).toContain('SENTINEL');
    expect(result).not.toContain('content omitted');
  });

  it('maps both UTF-16 units of a decoded entity to the entire source entity', () => {
    const result = clean(sanitizePublishedText('safe 😀 password=&#x1F600; SENTINEL'));
    expect(result.split('😀')).toHaveLength(2);
    expect(result).toContain('REDACTED');
    expect(result).toContain('SENTINEL');
  });

  it.each([
    ['image', (value: string) => `![${value}](https://x.test)`],
    ['comment', (value: string) => `<!--${value}-->`],
    ['attribute', (value: string) => `<i a="${value}">`],
  ] as const)('handles100 distinct benign %s owners without branch expansion', (_name, node) => {
    const input =
      'SAFE_BEFORE ' +
      Array.from({ length: 100 }, (_, index) => node(`ordinary${index}`)).join(' ') +
      ' SAFE_AFTER SENTINEL';
    expect(input.length).toBeLessThan(4096);
    const start = performance.now();
    const result = clean(sanitizePublishedText(input, { maxLength: 65535 }));
    expect(result).toContain('SAFE_BEFORE');
    expect(result).toContain('SAFE_AFTER SENTINEL');
    expect(result).not.toContain('content omitted');
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it('keeps benign owners separate from a real hidden credential header', () => {
    const benign = Array.from({ length: 100 }, (_, index) => `<i a="ordinary${index}">`).join(' ');
    const input = `SAFE_BEFORE ${benign} <!--password=-->${secret} SAFE_AFTER SENTINEL`;
    expect(input.length).toBeLessThan(4096);
    const result = clean(sanitizePublishedText(input, { maxLength: 65535 }));
    expect(result).not.toContain(secret);
    expect(result).toContain('SAFE_BEFORE');
    expect(result).toContain('SAFE_AFTER SENTINEL');
    expect(result).not.toContain('content omitted');
  });

  it.each([
    `<!--password="-->${secret} with spaces" SENTINEL`,
    `<!--password={-->"value":"${secret} with spaces"} SENTINEL`,
    `<i title="password=">${secret} "SENTINEL evidence"`,
    `password=<i title="password=other"> SENTINEL`,
    `<!--Bearer existing --> SENTINEL`,
    `\`https://safe.test/password=\` SENTINEL`,
    `<i title="https://safe.test/password="> SENTINEL`,
    `\\href{https://safe.test/password=}{} SENTINEL`,
    `<!--password=-->syntheticSecretTail9_token=x SENTINEL`,
    `<!--password=-->"syntheticSecretTail9_token": x SENTINEL`,
    `<!--pass&#119;ord=-->${secret} SENTINEL`,
    `<!--B&#101;arer -->${secret} SENTINEL`,
    `<!--pass&#xE000;CTRQK42&#xE001;word=-->${secret} SENTINEL`,
    `<!--password=-->https://safe.test/path SENTINEL`,
    `<i title="Bearer ">![safe](x) SENTINEL`,
    `\\href{password=}{https://safe.test/path SENTINEL}`,
  ])('preserves semantic value boundaries without resurrecting completed headers: %s', (text) => {
    const result = clean(sanitizePublishedText(text));
    expect(result).not.toContain(secret);
    expect(result).not.toContain('with spaces');
    expect(result).toContain('SENTINEL');
    expect(result).not.toContain('content omitted');
  });

  it.each([
    'password=' + ' '.repeat(3000),
    'password' + ' '.repeat(3000) + '= ',
    'Bearer ' + ' '.repeat(3000),
  ])('preserves an occupied removed value after long header whitespace', (header) => {
    const result = clean(
      sanitizePublishedText(header + 'https://safe.test/path SENTINEL', { maxLength: 65535 }),
    );
    expect(result).toContain('SENTINEL');
    expect(result).not.toContain('safe.test');
    expect(result).not.toContain('content omitted');
  });

  it.each([false, true])(
    'handles the exact pending-recognition work boundary (one extra unit=%s)',
    (extra) => {
      const prefix = 'o'.repeat(218) + ' ';
      const pending = Array.from(
        { length: 128 },
        (_, index) => `<i a=${extra && index === 127 ? 'x' : ''}token&#61;>`,
      ).join('');
      const result = clean(
        sanitizePublishedText(prefix + pending + secret + ' SENTINEL', { maxLength: 65535 }),
      );
      expect(result).not.toContain(secret);
      if (extra) expect(result).toBe('[content omitted]');
      else {
        expect(result).toContain('SENTINEL');
        expect(result).not.toContain('content omitted');
      }
    },
  );

  it.each([
    ['legacy GitHub', 'ghp_' + 'Q'.repeat(36), 'Q'.repeat(10)],
    ['OAuth GitHub', 'gho_' + 'Q'.repeat(36), 'Q'.repeat(10)],
    ['user GitHub', 'ghu_' + 'Q'.repeat(36), 'Q'.repeat(10)],
    ['refresh GitHub', 'ghr_' + 'Q'.repeat(36), 'Q'.repeat(10)],
    ['fine-grained GitHub', 'github_pat_' + 'Q'.repeat(36), 'Q'.repeat(10)],
    ['AWS', 'AKIA' + 'Q'.repeat(16), 'Q'.repeat(10)],
    ['Slack', 'xoxb-' + 'Q'.repeat(20), 'Q'.repeat(10)],
    ['driver database URL', 'postgresql+psycopg://u:' + secret + '@db.invalid/db', secret],
    ['Bearer', 'Bearer ' + secret, secret],
    ['quoted key', '"db/password": "' + secret + ' with spaces"', secret],
    ['composite', 'password={"nested":["' + secret + '"]}', secret],
    [
      'private key',
      '-----BEGIN ENCRYPTED PRIVATE KEY-----\n' + secret + '\n-----END ENCRYPTED PRIVATE KEY-----',
      secret,
    ],
  ] as const)(
    'retains baseline %s privacy in literal code without granting ownership',
    (_name, value, absent) => {
      for (const wrapper of [
        (value: string) => `\`${value}\``,
        (value: string) => `\n~~~\n${value}\n~~~\n`,
        (value: string) => '    ' + value.replaceAll('\n', '\n    ') + '\n',
      ]) {
        const result = clean(sanitizePublishedText(wrapper(value) + '\n\nSENTINEL'));
        expect(result).not.toContain(absent);
        expect(result).toContain('SENTINEL');
        expect(result).not.toContain('html removed');
        expect(result).not.toContain('image removed');
      }
    },
  );

  it.each([
    ['comment', (value: string) => `<!--${value}-->`],
    ['attribute', (value: string) => `<i a="${value}">`],
    ['image', (value: string) => `![${value}](x)`],
    ['href', (value: string) => `\\href{${value}}{}`],
  ] as const)(
    'retains private-key privacy with BEGIN/END independently hidden in %s',
    (_name, node) => {
      for (const [hiddenBegin, hiddenEnd] of [
        [true, false],
        [false, true],
        [true, true],
      ]) {
        const begin = '-----BEGIN RSA PRIVATE KEY-----';
        const end = '-----END RSA PRIVATE KEY-----';
        const value = `before\n\n${hiddenBegin ? node(begin) : begin}\n\n${secret}\n\n${hiddenEnd ? node(end) : end}\n\nSENTINEL`;
        const result = clean(sanitizePublishedText(value));
        expect(result).not.toContain(secret);
        expect(result).not.toContain('PRIVATE KEY');
        expect(result).toContain('SENTINEL');
      }
    },
  );

  it.each([
    ['password=\n\n[ref]: https://safe.test\n\nPUBLIC_AFTER SENTINEL', 'PUBLIC_AFTER'],
    ['[ref]: https://safe.test "password="\n\n' + secret + ' SENTINEL', ''],
    [
      '[ref]: https://safe.test "password="\n\n[other]: https://safe.test\n\nPUBLIC_AFTER SENTINEL',
      'PUBLIC_AFTER',
    ],
    [
      '[ref]: https://safe.test "password="\n\n[ref]: https://safe.test "Bearer "\n\n' +
        secret +
        ' SENTINEL',
      '',
    ],
  ] as const)(
    'preserves nonpublishing reference values and actual block boundaries: %s',
    (input, evidence) => {
      const result = clean(sanitizePublishedText(input));
      expect(result).not.toContain(secret);
      expect(result).not.toContain('safe.test');
      expect(result).toContain('SENTINEL');
      if (evidence) expect(result).toContain(evidence);
      expect(result).not.toContain('content omitted');
    },
  );

  it.each(['', 'A'])(
    'never publishes virtual occupancy bytes inside a retained quoted key (%s)',
    (literal) => {
      const input = `{"note password=${literal}<i>suffix": "${secret}"} SENTINEL`;
      const result = clean(sanitizePublishedText(input));
      expect(result).toContain(`password=${literal}suffix`);
      expect(result).not.toContain(secret);
      expect(result).toContain('SENTINEL');
    },
  );

  it.each(['', 'RSA ', 'OPENSSH ', 'ENCRYPTED ', 'PGP '])(
    'retains complete private-key body privacy for type%s',
    (type) => {
      const block = type === 'PGP ' ? ' BLOCK' : '';
      const value = `before\n\n<!-- -----BEGIN ${type}PRIVATE KEY${block}----- -->\n${secret}\n-----END ${type}PRIVATE KEY${block}-----\n\nSENTINEL`;
      const result = clean(sanitizePublishedText(value));
      expect(result).not.toContain(secret);
      expect(result).not.toContain('PRIVATE KEY');
      expect(result).toContain('SENTINEL');
    },
  );
});
