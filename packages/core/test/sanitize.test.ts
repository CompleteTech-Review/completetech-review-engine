import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/index.js';
import { sliceCodeUnits } from '../src/sanitize.js';

describe('published text sanitizer', () => {
  it('removes HTML, images and links and escapes Markdown', () => {
    const result = sanitizePublishedText(
      '<img src=x onerror=alert(1)> **bold** [x](https://evil.example) | pipe',
    );
    expect(result).not.toContain('<img');
    expect(result).not.toContain('https://evil.example');
    expect(result).not.toContain('&lt;img');
    expect(result).toContain('\\*\\*bold\\*\\*');
    expect(result).toContain('\\| pipe');
  });

  it('removes image, link and HTML markup including non-http destinations', () => {
    for (const input of [
      '![pixel](//evil.example/pixel)',
      '[visit](ftp://evil.example/track)',
      '![pixel][ref]\n\n[ref]: //evil.example/pixel',
      '<img src=x>',
      '<https://evil.example/a>',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toMatch(/evil\.example|pixel|<img|&lt;img|ftp:/);
    }
  });

  it('handles nested, malformed and rejected destinations conservatively', () => {
    for (const input of [
      '[outer [inner]](javascript:alert(1))',
      '![nested [image]](data:image/png;base64,AAAA)',
      '<img src="unfinished',
      '[x](//evil.example/path)',
      '[x](mailto:user@example.com)',
      '9https://evil.example/a _www.evil.example/b',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toMatch(/evil\.example|data:image|javascript:|mailto:|<img|&lt;img/);
    }
    expect(sanitizePublishedText('`<img src=x>`')).toContain('&lt;img src=x&gt;');
    expect(sanitizePublishedText('safe #123 owner/repo#5 GH-7 @octocat')).toContain('GH-\u200B7');
    expect(sanitizePublishedText('safe #123 owner/repo#5 GH-7 @octocat')).toContain('#\u200B123');
    expect(sanitizePublishedText('safe @octocat')).toContain('@\u200Boctocat');
    expect(sanitizePublishedText('a'.repeat(5000))).toHaveLength(4000);
  });

  it('normalizes decoded invisibles before redacting credentials', () => {
    for (const input of [
      'pass&#x200b;word=hunter2',
      `gh&shy;p_${'a'.repeat(36)}`,
      'abc&#x202e;def',
      '&#xE000;CTRQK0&#xE001;',
    ]) {
      expect(sanitizePublishedText(input)).not.toMatch(/hunter2|a{20}|\u202e|CTRQK/);
    }
  });

  it('preserves ordinary code while removing active markup and links', () => {
    const result = sanitizePublishedText(
      '`for (let i=0;i<n;i++)` Promise<void> matrix[i][j] `handlers[type](event)` //TODO a//b',
    );
    for (const part of [
      'i&lt;n',
      'Promise&lt;void&gt;',
      'matrix',
      'handlers',
      'event',
      '//TODO',
      'a//b',
    ])
      expect(result).toContain(part);
    expect(sanitizePublishedText('see [docs](https://evil.example) done')).toContain(
      'link removed',
    );
  });

  it('neutralizes autolink shapes and preserves a long Unicode limit', () => {
    for (const value of ['www.(evil.example', 'x@_evil.example', 'xmpp:a@_b.example', 'c742728']) {
      expect(sanitizePublishedText(value)).not.toContain(value);
    }
    expect(
      Array.from(sanitizePublishedText('😀'.repeat(10000), { maxLength: 10000 })),
    ).toHaveLength(10000);
  });

  it('preserves code-shaped text and marks omitted complex input', () => {
    const result = sanitizePublishedText(
      '`![]` x![ and the rest; a <b and the rest; 1. First step',
    );
    expect(result).toContain('and the rest');
    expect(sanitizePublishedText('agent@2.0.0.rc')).toContain('agent@');
    expect(sanitizePublishedText('prefix ' + '*'.repeat(5000), { maxLength: 4000 })).toContain(
      'content omitted',
    );
    expect(sanitizePublishedText('see [documentation](https://evil.example/docs) now')).toContain(
      'documentation',
    );
  });

  it('marks nesting loss and removes adjacent relative destinations', () => {
    const nested = sanitizePublishedText(
      'Before\n\n' + '> '.repeat(40) + 'Important explanation\n\nAfter',
    );
    expect(nested).toContain('content omitted');
    expect(nested).toContain('After');
    const link = sanitizePublishedText('See[guide](confidentialroute)');
    expect(link).toContain('guide');
    expect(link).toContain('link removed');
    expect(link).not.toContain('confidentialroute');
  });

  it('neutralizes dollar math within output bounds', () => {
    expect(sanitizePublishedText('$x$')).toBe('＄x＄');
    for (let n = 1; n < 50; n++) {
      const out = sanitizePublishedText('aa$x$bb', { maxLength: n });
      expect(out).not.toContain('$');
      expect(Array.from(out).length).toBeLessThanOrEqual(n);
    }
  });

  it('removes GFM email and www destinations despite escaping', () => {
    for (const value of [
      'x@_a.b',
      'x@_123.b',
      'x@_a.1b',
      'x+y@_a.b',
      'www.(evil.example',
      'www.)evil.example',
    ]) {
      const out = sanitizePublishedText(value);
      expect(out).toContain('link removed');
      expect(out).not.toMatch(/_a|evil\.example/);
    }
  });

  it('preserves explicit removal markers and surrounding evidence', () => {
    expect(sanitizePublishedText('www.(evil.example')).toContain('link removed');
    expect(sanitizePublishedText('x@_a.b')).toContain('link removed');
    expect(sanitizePublishedText('x@_evil.example')).toContain('link removed');
    expect(sanitizePublishedText('custom://evil.example/path')).not.toContain('evil.example');
    const fallback = sanitizePublishedText('[label](javascript:evil)');
    expect(fallback).toBe('label \\[link removed\\]');
    expect(fallback).toContain('label');
    expect(fallback).toContain('link removed');
    expect(fallback).not.toContain('evil');
    expect(sanitizePublishedText('![label](//evil.example/x)')).toContain('image removed');
    const html = sanitizePublishedText(
      '<details>\nVisible first\n<!-- secret comment -->\nVisible second\n</details>',
    );
    expect(html).toContain('html removed');
    expect(html).not.toContain('secret comment');
    expect(html).toContain('Visible first');
    expect(html).toContain('Visible second');
    const list = sanitizePublishedText('1. **First**\n2. Second');
    expect(list).toContain('1\\. \\*\\*First\\*\\*');
    expect(list).toContain('2\\. Second');
  });

  it('removes GFM punctuation-led email destinations', () => {
    for (const value of [
      'x@-.b',
      'x@.b',
      'x@-1.b',
      'x@.1b',
      'a.b@--.c',
      'mailto:(x@-.b)',
      'xmpp:(a@.1b)',
    ]) {
      const out = sanitizePublishedText(value);
      expect(out).not.toMatch(/@[-.]/);
      expect(out).toMatch(/link removed|@\u200B/);
    }
    expect(sanitizePublishedText('agent@2.0.0.rc')).toContain('agent@\u200B2.0.0.rc');
  });

  it('removes multiline HTML attributes while retaining evidence and code', () => {
    for (const tag of ['iframe', 'div', 'img']) {
      const out = sanitizePublishedText(
        `<${tag}\nsrc="//evil.example/path" title="a > b">\nExplanation\n</${tag}>`,
      );
      expect(out).not.toContain('evil.example');
      expect(out).not.toContain('&lt;' + tag);
      expect(out).toContain('html removed');
      expect(out).toContain('Explanation');
    }
    expect(sanitizePublishedText('```html\n<img src=x>\n```')).toContain('&lt;img src=x&gt;');
    const nestedImg = sanitizePublishedText(
      '<div>\n<img\nsrc="//evil.example/path">\nNested explanation\n</div>',
    );
    expect(nestedImg).not.toContain('evil.example');
    expect(nestedImg).toContain('Nested explanation');
    expect(nestedImg).toContain('html removed');
  });

  it('removes malformed and special HTML blocks with explicit markers', () => {
    for (const [input, expected] of [
      [
        '<div title="a > b" src="//evil.example/x">\nEvidence\n</div>',
        '[html removed]\nEvidence\n[html removed]',
      ],
      [
        "<div data-x=it's>\nEvidence\n<img src=x>\n</div>",
        '[html removed]\nEvidence\n[html removed]\n[html removed]',
      ],
      [
        "<div data-x=it's>\nDon't drop this evidence\n</div>",
        "[html removed]\nDon't drop this evidence\n[html removed]",
      ],
      [
        '<div title=\'unfinished>\nEvidence\n<iframe src="//evil.example"></iframe>\n</div>',
        '[html removed]\nEvidence\n[html removed][html removed]\n[html removed]',
      ],
      ['<div>\n<img\nsrc="//evil.example/x"', '[html removed]\n[html removed]'],
      [
        '<div>\n<iframe title="x>y"\nsrc="//evil.example/x"\nExplanation after',
        '[html removed]\n[html removed]',
      ],
      [
        "<div>\n<img alt='>' src=\"//evil.example/x\" title='unfinished\n</div>",
        '[html removed]\n[html removed]',
      ],
      ['<div>\n<img alt=\'>\' src="//evil.example/x"', '[html removed]\n[html removed]'],
      ['<!-- comment -->\nEvidence', '[html removed]\nEvidence'],
      ['<!-->important evidence', '[html removed]important evidence'],
      ['<!--->important evidence', '[html removed]important evidence'],
      ['<?pi href="//evil.example"?>\nEvidence', '[html removed]\nEvidence'],
      ['<!DOCTYPE html SYSTEM "//evil.example">\nEvidence', '[html removed]\nEvidence'],
      ['<![CDATA[//evil.example]]>\nEvidence', '[html removed]\nEvidence'],
      ['<div>\n<?pi href="//evil.example/x"', '[html removed]\n[html removed]'],
      ['<div>\n<!DOCTYPE html SYSTEM "//evil.example/x"', '[html removed]\n[html removed]'],
      ['<div>\n<![CDATA[//evil.example/x', '[html removed]\n[html removed]'],
      ['<![CDATA[a>b //evil.example]]>\nEvidence', '[html removed]\nEvidence'],
      ['<?pi a>b href="//evil.example"?>\nEvidence', '[html removed]\nEvidence'],
    ] as const) {
      expect(sanitizePublishedText(input)).toBe(
        expected.replaceAll('[html removed]', '\\[html removed\\]'),
      );
    }
  });

  it('removes recognizable unfinished constructs in inline prose and preserves code', () => {
    for (const suffix of [
      '<img\nsrc="//evil.example/path"\nalt="y"',
      '<iframe src="//evil.example/path"',
      '<?pi href="//evil.example/path"',
      '<![CDATA[//evil.example/path',
      '<IMG\nSRC="//evil.example/path"',
      '<IfRaMe\nSrC="//evil.example/path"',
      '<img alt="**description**"\nsrc="//evil.example/path"',
      '<iframe title="*description*"\nsrc="//evil.example/path"',
      '<img alt=x *src="//evil.example/path"*',
      '<video src="//evil.example/path"',
      '<embed src="//evil.example/path"',
      '<object data="//evil.example/path"',
      '<source srcset="//evil.example/path"',
      '<a href="//evil.example/path"',
      '<link href="//evil.example/path"',
      '<input type=image src="//evil.example/path"',
      '<image href="//evil.example/path"',
      '<!DOCTYPE html SYSTEM "//evil.example/path"',
    ]) {
      expect(sanitizePublishedText('Path ' + suffix)).toBe('Path \\[html removed\\]');
      expect(sanitizePublishedText('src/' + suffix)).toBe('src/\\[html removed\\]');
    }
    expect(sanitizePublishedText('a <b and `x <img src=y`')).toBe('a &lt;b and x &lt;img src=y');
    expect(sanitizePublishedText('Path <svg><image href="//evil.example/path"')).toBe(
      'Path \\[html removed\\]\\[html removed\\]',
    );
    expect(sanitizePublishedText('Path <img\nsrc=x is left.\nImportant tail.')).toBe(
      'Path \\[html removed\\] is left.\nImportant tail.',
    );
    for (const prose of [
      'Replace <img with <Image from next/image to optimize loading.\nThe fix also adds alt text.',
      'The <iframe element here is unsandboxed\nso scripts can run; add sandbox.',
      'The file must start with <?php\ndeclare(strict_types=1); is missing.',
      'Is the result <? The second line explains the real impact.',
    ]) {
      const out = sanitizePublishedText(prose);
      expect(out).toContain(
        prose.includes('<img') ? '&lt;img' : prose.includes('<iframe') ? '&lt;iframe' : '&lt;?',
      );
      expect(out).toContain(
        prose.includes('alt text')
          ? 'alt text'
          : prose.includes('sandbox.')
            ? 'add sandbox.'
            : prose.includes('declare')
              ? 'is missing.'
              : 'real impact.',
      );
    }
    expect(
      sanitizePublishedText('Use `<img>` here; then <img\nsrc=x is left.\nImportant tail.'),
    ).toContain('Important tail.');
  });

  it('marks only real nesting overflow', () => {
    for (const content of ['*kept nineteen*', '# heading']) {
      const out = sanitizePublishedText('> '.repeat(19) + content);
      expect(out).not.toContain('content omitted');
      expect(out).toContain(content.includes('heading') ? 'heading' : 'kept nineteen');
    }
    expect(sanitizePublishedText('Before\n\n' + '> '.repeat(40) + 'hidden\n\nAfter')).toContain(
      'content omitted',
    );
    const prefix = '> '.repeat(17);
    const table = [prefix + '| A | B |', prefix + '| --- | --- |', prefix + '| one | two |'].join(
      '\n',
    );
    const tableOut = sanitizePublishedText(table);
    expect(tableOut).toContain('one');
    expect(tableOut).not.toContain('content omitted');
    const list = Array.from({ length: 15 }, (_, i) => '  '.repeat(i) + '- **item ' + i + '**').join(
      '\n',
    );
    expect(sanitizePublishedText(list)).toContain('content omitted');
  });

  it('bounds work on long multiline tags and keeps unicode limits', () => {
    const start = performance.now();
    const out = sanitizePublishedText('<div\n' + 'a="x" '.repeat(30_000), { maxLength: 65535 });
    expect(performance.now() - start).toBeLessThan(3000);
    expect(Array.from(out).length).toBeLessThanOrEqual(65535);
    expect(sanitizePublishedText('😀'.repeat(10_000), { maxLength: 10_000 })).toHaveLength(20_000);
  });

  it('pins preserved code and marker forms', () => {
    const fence = sanitizePublishedText('Fix:\n```ts\nconst limit = arr.length;\n```\nDone');
    expect(fence).toContain('const limit = arr.length;');
    expect(sanitizePublishedText('Intro **x**\n\n    const value = 42;\n')).toContain(
      'const value = 42;',
    );
    const list = sanitizePublishedText('5. **step five**\n6. step six');
    expect(list).toContain('5\\.');
    expect(list).toContain('6\\.');
    expect(sanitizePublishedText('- **bullet**')).toContain('\\- ');
    expect(sanitizePublishedText('![alt](javascript:y) tail')).toBe('\\[image removed\\] tail');
    expect(sanitizePublishedText('$$\\href{//evil.example}{safe label}$$')).toContain('safe label');
  });

  it('neutralizes mentions', () => {
    const result = sanitizePublishedText('@octocat @org/team');
    expect(result).toContain('@\u200Boctocat');
    expect(result).toContain('@\u200Borg/team');
  });

  it('redacts credentials revealed by Markdown entity decoding', () => {
    expect(sanitizePublishedText('password&#61;hunter2')).not.toContain('hunter2');
  });

  it('redacts common secrets', () => {
    const token = `ghp_${'a'.repeat(36)}`;
    const accessKey = `AKIA${'A'.repeat(16)}`;
    const result = sanitizePublishedText(
      `token=${token} ${accessKey} password=hunter2\n` +
        '-----BEGIN RSA PRIVATE KEY-----\nsecret\n-----END RSA PRIVATE KEY-----',
    );
    expect(result).not.toContain(token);
    expect(result).not.toContain(accessKey);
    expect(result).not.toContain('hunter2');
    expect(result).toContain('REDACTED');
  });

  it('redacts standalone token shapes and every credential key spelling', () => {
    const accessKey = `AKIA${'A'.repeat(16)}`;
    expect(sanitizePublishedText(accessKey)).not.toContain(accessKey);
    for (const key of [
      'PASSWORD',
      'passwd',
      'secret',
      'token',
      'apiKey',
      'api_key',
      'api-key',
      'accessKey',
      'access_key',
      'access-key',
      'privateKey',
      'private_key',
      'private-key',
      'databaseUrl',
      'database_url',
      'database-url',
    ]) {
      const output = sanitizePublishedText(`${key}=syntheticValue987`);
      expect(output).not.toContain('syntheticValue987');
      expect(output).toContain('REDACTED');
    }
  });

  it('collapses line breaks and truncates', () => {
    const result = sanitizePublishedText('line one\nline two', {
      singleLine: true,
      maxLength: 10,
    });
    expect(result).not.toContain('\n');
    expect(Array.from(result).length).toBeLessThanOrEqual(10);
  });

  it('preserves ordinary text', () => {
    expect(sanitizePublishedText('Fix src/eval.ts')).toContain('Fix src/eval.ts');
  });

  it('redacts prefixed assignments, database URLs and PGP keys', () => {
    const token = `ghp_${'b'.repeat(36)}`;
    const secret = 'c'.repeat(40);
    const result = sanitizePublishedText(
      `DB_PASSWORD=hunter2 ACCESS_TOKEN=${token} ` +
        `AWS_SECRET_ACCESS_KEY=${secret} CLIENT_SECRET=${secret} ` +
        `GITHUB_WEBHOOK_SECRET=${secret} SECRET_KEY=abc123 ` +
        `PASSWORD_HASH=def456 PRIVATE_KEY=ghi789 ` +
        'DATABASE_URL=postgres://user:pass@host/db\n' +
        '-----BEGIN PGP PRIVATE KEY BLOCK-----\nsecret\n' +
        '-----END PGP PRIVATE KEY BLOCK-----',
    );
    expect(result).not.toContain('hunter2');
    expect(result).not.toContain(token);
    expect(result).not.toContain(secret);
    expect(result).not.toContain('abc123');
    expect(result).not.toContain('def456');
    expect(result).not.toContain('ghi789');
    expect(result).not.toContain('user:pass');
    expect(result).not.toContain('BEGIN PGP');
    expect(result).toContain('REDACTED');
  });

  it('redacts JSON keys, long/suffixed names and driver database URLs', () => {
    const longPrefix = `${'A'.repeat(64)}_PASSWORD=hunter2`;
    const result = sanitizePublishedText(
      `${longPrefix} ` +
        '{"password": "hunter2", "secret": "s3cr3t", "token": "abc123", "api_key": "def456"} ' +
        'PASSWORD_HASH_VALUE=hash1 SECRET_KEY_VALUE=secret1 ACCESS_TOKEN_VALUE=token1 ' +
        'postgresql+psycopg://u:p@h/db postgresql+asyncpg://u:p@h/db ' +
        'sqlserver://u:p@h/db mariadb://u:p@h/db cockroachdb://u:p@h/db ' +
        'rediss://u:p@h/db amqps://u:p@h/db mssql://u:p@h/db\n' +
        '-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n-----END OPENSSH PRIVATE KEY-----\n' +
        '-----begin encrypted private key-----\nsecret\n-----end encrypted private key-----',
    );
    for (const value of [
      'hunter2',
      's3cr3t',
      'abc123',
      'def456',
      'hash1',
      'secret1',
      'token1',
      'u:p',
      'BEGIN OPENSSH',
      'begin encrypted',
    ]) {
      expect(result).not.toContain(value);
    }
    expect(result).toContain('REDACTED');
  });

  it('redacts fields with whitespace inside quoted key boundaries', () => {
    for (const input of ['{" password ": "example"}', "'\tpassword\t' = example"]) {
      const result = sanitizePublishedText(input);
      expect(result).toContain('REDACTED');
      expect(result).not.toContain('example');
    }
  });

  it('preserves semicolon-delimited fields after quoted values', () => {
    const result = sanitizePublishedText('"password" = "sample; value";status=ready');
    expect(result).toContain(';status=ready');
    expect(result).toContain('REDACTED');
    expect(result).not.toContain('sample');
  });

  it('redacts quoted and punctuated assignment values', () => {
    const result = sanitizePublishedText(
      '{"password": " hunter2", "secret": "ab,cd"} ' +
        `password=don't password=""hunter2 password=,hunter2 password=ab,cd ` +
        'mysql+pymysql://u:p@h/db mariadb+mariadbconnector://u:p@h/db ' +
        'mssql+pyodbc://u:p@h/db',
    );
    for (const value of [' hunter2', 'ab,cd', "don't", 'hunter2', 'u:p']) {
      expect(result).not.toContain(value);
    }
    expect(result).toContain('REDACTED');
  });

  it('redacts quoted-prefix values with trailing suffix text', () => {
    const result = sanitizePublishedText(
      'password="decoy"hunter2 password=\'don\'t\' password="ab"cd ' +
        'password="decoy";hunter2 password="decoy"/hunter2 password="decoy",hunter2',
    );
    for (const value of ['hunter2', "don't", 'cd', "t'"]) {
      expect(result).not.toContain(value);
    }
    expect(result).toContain('REDACTED');
  });

  it('redacts a following assignment after a quoted value', () => {
    const result = sanitizePublishedText(
      'password="hunter2",secret= "s3cr3t" password="ab";token= "abc123"',
    );
    for (const value of ['hunter2', 's3cr3t', 'abc123']) {
      expect(result).not.toContain(value);
    }
    expect(result).toContain('REDACTED');

    const unquoted = sanitizePublishedText('password=hunter2,secret= "s3cr3t"');
    expect(unquoted).not.toContain('hunter2');
    expect(unquoted).not.toContain('s3cr3t');
    expect(unquoted).toContain('REDACTED');
  });

  it('redacts nested composite values after quoted and bare keys', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['{"password": {"secret": "s3cr3t"}}', 's3cr3t'],
      ['{"password": [ "s3cr3t" ]}', 's3cr3t'],
      ['password={"secret": "s3cr3t"}', 's3cr3t'],
      ['password=[ "s3cr3t" ]', 's3cr3t'],
      ['{"password": {"outer": {"inner": "s3cr3t"}}}', 's3cr3t'],
      ['{"password": {"a": {"b": {"c": "s3cr3t"}}}}', 's3cr3t'],
      ['password={"note":"x}y","value":"hunter2"}', 'hunter2'],
      ['password=["decoy]","s3cr3t"]', 's3cr3t'],
      ['{"password": ["decoy]", "s3cr3t"]}', 's3cr3t'],
    ];
    for (const [input, secret] of cases) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain(secret);
      expect(result).toContain('REDACTED');
    }
  });

  it('stops before punctuation and quoted next keys', () => {
    for (const input of [
      'password=hunter2,db/password= "s3cr3t"',
      'password=hunter2,"secret": "s3cr3t"',
      'password="hunter2","secret": "s3cr3t"',
      'password="hunter2",db/password= "s3cr3t"',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).not.toContain('s3cr3t');
      expect(result).toContain('REDACTED');
    }
  });

  it('does not redact beyond a credential-shaped string literal', () => {
    const result = sanitizePublishedText(
      '{"note": "the \\"password\\": {\\"a\\": 1}", "keep": "x"}',
    );
    expect(result).toContain('keep');
    expect(result).toContain('x');
  });

  it('fails closed for malformed no-comma continuations inside an unclosed credential composite', () => {
    const plain = sanitizePublishedText('{"note": "the password: {broken" "keep": "x"}');
    expect(plain).toContain('REDACTED');
    expect(plain).not.toContain('keep');
    expect(plain).not.toContain('x');

    const tailSecret = sanitizePublishedText(
      '{"note": "the password: {"user": "admin" "pass": "s3cr3t"}',
    );
    expect(tailSecret).not.toContain('s3cr3t');
    expect(tailSecret).not.toContain('"pass"');
    expect(tailSecret).toContain('REDACTED');
  });

  it('redacts composite credentials inside quoted strings without losing the body', () => {
    const json = '{"note": "the password: {\\"a\\": \\"s3cr3t\\"}", "keep": "x"}';
    const result = sanitizePublishedText(json);
    expect(result).not.toContain('s3cr3t');
    expect(result).toContain('REDACTED');
    expect(result).toContain('keep');
    expect(result).toContain('x');

    const bare = sanitizePublishedText('"the password: {"a": "s3cr3t"}"');
    expect(bare).not.toContain('s3cr3t');
    expect(bare).toContain('REDACTED');
  });

  it('fails closed for unclosed composites inside quoted strings', () => {
    for (const input of [
      '"the password: {"a": "s3cr3t',
      '{"note": "the password: {\\"a\\": \\"s3cr3t',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('s3cr3t');
    }
  });

  it('detects long next-assignment keys within the documented name bound', () => {
    for (const prefix of ['A'.repeat(121), 'A'.repeat(500)]) {
      const result = sanitizePublishedText(`password=hunter2,${prefix}secret= "s3cr3t"`);
      expect(result).not.toContain('hunter2');
      expect(result).not.toContain('s3cr3t');
    }
  });

  it('detects next keys with whitespace before the delimiter', () => {
    for (const separator of [' ', '\t', '\n', '  ']) {
      for (const input of [
        `password=hunter2,secret${separator}= "s3cr3t"`,
        `password=hunter2,db/password${separator}= "s3cr3t"`,
        `password="hunter2",secret${separator}= "s3cr3t"`,
      ]) {
        const result = sanitizePublishedText(input);
        expect(result).not.toContain('hunter2');
        expect(result).not.toContain('s3cr3t');
      }
    }
  });

  it('preserves assignment boundaries with one or multiple delimiters', () => {
    const cases = [
      ['password=a,tokenx,secretx end', 'password=\\[REDACTED\\] end'],
      ['password="a,tokenx"suffix end', 'password=\\[REDACTED\\] end'],
      ["password='a,secretx'suffix end", 'password=\\[REDACTED\\] end'],
      ['password=a,token=b end', 'password=\\[REDACTED\\],token=\\[REDACTED\\] end'],
      ['password=a;secret=b end', 'password=\\[REDACTED\\];secret=\\[REDACTED\\] end'],
      ['password=a,"secret":"b" end', 'password=\\[REDACTED\\],"secret": \\[REDACTED\\] end'],
      ['password=a,tokenx:tail', 'password=\\[REDACTED\\],tokenx=\\[REDACTED\\]'],
      ['password=', 'password='],
      ['ordinary,tokenx', 'ordinary,tokenx'],
    ];
    for (const [input, expected] of cases) expect(sanitizePublishedText(input!)).toBe(expected);
  });

  it('bounds next-key checks on long comma-heavy input', () => {
    const cpuMicros = (input: string): number => {
      const before = process.cpuUsage();
      sanitizePublishedText(input, { maxLength: 65535 });
      const delta = process.cpuUsage(before);
      return delta.user + delta.system;
    };
    const measure = (payload: string): number => {
      const input = 'password=' + payload.repeat(25_000);
      expect(input.length).toBeGreaterThan(200_000);
      cpuMicros(input);
      return Math.min(...Array.from({ length: 5 }, () => cpuMicros(input)));
    };

    // CPU time is independent of CI runner load. At this 200k workload the earlier
    // super-linear implementation measured 2.08-2.67 s CPU; the current implementation
    // is ~0.1 s. A 1.5 s ceiling catches the regression with a wide margin and avoids
    // the Windows CPU-clock quantization seen when timing a 50k input.
    for (const payload of ['a,tokenx', 'a,secretx']) {
      expect(measure(payload)).toBeLessThan(1_500_000);
    }
  }, 20_000);

  it('fails closed for an unbalanced composite value', () => {
    const result = sanitizePublishedText('password={"a": "s3cr3t"');
    expect(result).not.toContain('s3cr3t');
    expect(result).toContain('REDACTED');
  });

  it('consumes invalid suffix text around quoted credential keys', () => {
    for (const input of [
      '{"password"junk: "hunter2"}',
      '{"password"junk= "hunter2"}',
      '{"password"}junk: "hunter2"',
      '"password"junk = "hunter2"',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).toContain('REDACTED');
    }
  });

  it('preserves the closing quote around redacted assignment strings', () => {
    expect(sanitizePublishedText('"password=hunter2"')).toBe('"password=\\[REDACTED\\]"');
    expect(sanitizePublishedText("'api_key=abc123'")).toBe("'api\\_key=\\[REDACTED\\]'");
  });

  it('removes marker-shaped input without a numeric index', () => {
    const result = sanitizePublishedText('pass\uE000CTRQK\uE001word=hunter2');
    expect(result).not.toContain('hunter2');
    expect(result).not.toContain('CTRQK');
    expect(result).toContain('REDACTED');

    const literal = sanitizePublishedText('safe \uE000CTRQK\uE001 text');
    expect(literal).not.toContain('CTRQK');
  });

  it('covers the 500-character name boundary and PUA endpoints', () => {
    for (const input of [
      `password${'A'.repeat(500)}=hunter2`,
      `${'A'.repeat(500)}password=hunter2`,
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).toContain('REDACTED');
    }

    const start = performance.now();
    sanitizePublishedText(`${'A'.repeat(501)}password=hunter2`);
    sanitizePublishedText(`password${'A'.repeat(501)}=hunter2`);
    expect(performance.now() - start).toBeLessThan(1000);

    expect(sanitizePublishedText('safe\uF8FF\uDB80\uDC00\uDBFF\uDFFD text')).toBe('safe text');
  });

  it('redacts names beyond 200 characters within the 500-character bound', () => {
    const result = sanitizePublishedText(`${'A'.repeat(201)}_PASSWORD=hunter2`);
    expect(result).not.toContain('hunter2');
    expect(result).toContain('REDACTED');
  });

  it('redacts JSON values around comma delimiters without leaking suffixes', () => {
    const result = sanitizePublishedText('{"password": "ab,cd", "secret": "s3cr3t"}');
    expect(result).not.toContain('ab,cd');
    expect(result).not.toContain('s3cr3t');
    expect(result).toContain('REDACTED');
  });

  it('redacts quoted keys with punctuation in the name', () => {
    for (const input of [
      '{"db/password": "hunter2"}',
      '"db/password" = "hunter2"',
      '{"db:password": "hunter2"}',
      '{"db password": "hunter2"}',
      '{"db@password": "hunter2"}',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).toContain('REDACTED');
    }

    const nonString = sanitizePublishedText('{"db/password": 12345,"secret": "sk-live-ABC123"}');
    expect(nonString).not.toContain('12345');
    expect(nonString).not.toContain('sk-live-ABC123');
    expect(nonString).toContain('"db/password"');
    expect(nonString).toContain('"secret"');
    expect(nonString).toContain('REDACTED');
  });

  it('pre-redacts multi-token values after quoted keys', () => {
    const pem = sanitizePublishedText(
      '"password": -----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----',
    );
    expect(pem).not.toContain('MIIE');
    expect(pem).not.toContain('PRIVATE KEY');
    expect(pem).toContain('REDACTED');

    const bearer = sanitizePublishedText('"password": Bearer abc123');
    expect(bearer).not.toContain('abc123');
    expect(bearer).toContain('REDACTED');

    const pgp = sanitizePublishedText(
      '"password": -----BEGIN PGP PRIVATE KEY BLOCK-----\nsecret\n' +
        '-----END PGP PRIVATE KEY BLOCK-----',
    );
    expect(pgp).not.toContain('secret');
    expect(pgp).toContain('REDACTED');
  });

  it('does not allow placeholder injection to split keywords', () => {
    const result = sanitizePublishedText('pass\uE000CTRQK999\uE001word=hunter2');
    expect(result).not.toContain('hunter2');
    expect(result).not.toContain('CTRQK');

    const literal = sanitizePublishedText('safe \uE000CTRQK0\uE001 text');
    expect(literal).not.toContain('\uE000');
    expect(literal).not.toContain('CTRQK');
  });

  it('redacts assignment strings inside quotes', () => {
    for (const input of [
      '"password=hunter2"',
      '"DB_PASSWORD=hunter2"',
      `'api_key=abc123'`,
      '"password: hunter2"',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).not.toContain('abc123');
      expect(result).toContain('REDACTED');
    }
  });

  it('preserves prefix+suffix quoted keys while redacting', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['{"db:password:hash": "hunter2"}', 'db:password:hash'],
      ['{"db:password:hash" = "hunter2"}', 'db:password:hash'],
      ['{"db/password=hash": "hunter2"}', 'db/password=hash'],
    ];
    for (const [input, key] of cases) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).toContain('REDACTED');
      expect(result).toContain(key);
    }
  });

  it('redacts quoted keys with delimiter punctuation or the other quote in the name', () => {
    const cases: readonly (readonly [string, string])[] = [
      ['{"password:db": "hunter2"}', 'password:db'],
      ['{"password=db": "hunter2"}', 'password=db'],
      [`{"user's password": "hunter2"}`, "user's password"],
      ["{'db\"password': 'hunter2'}", 'db"password'],
    ];
    for (const [input, key] of cases) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).toContain('REDACTED');
      expect(result).toContain(key);
    }

    const nonString = sanitizePublishedText('{"password:db": 12345,"secret": "sk-live-ABC123"}');
    expect(nonString).not.toContain('12345');
    expect(nonString).not.toContain('sk-live-ABC123');
    expect(nonString).toContain('password:db');
    expect(nonString).toContain('secret');
    expect(nonString).toContain('REDACTED');
  });

  it('redacts quoted-key assignments using =', () => {
    for (const input of [
      '"password" = "hunter2"',
      '"password"="hunter2"',
      '"DB_PASSWORD"="hunter2"',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('hunter2');
      expect(result).toContain('REDACTED');
    }
  });

  it('redacts non-string JSON values without leaking the next key', () => {
    const result = sanitizePublishedText(
      '{"password": 12345,"secret": "sk-live-ABC123"} ' + '[{"password": 12345},{"token": "abc"}]',
    );
    expect(result).not.toContain('12345');
    expect(result).not.toContain('sk-live-ABC123');
    expect(result).not.toContain('"abc"');
    expect(result).toContain('"password"');
    expect(result).toContain('"secret"');
    expect(result).toContain('"token"');
    expect(result).toContain('REDACTED');
  });

  it('redacts adjacent JSON pairs and arrays without leaking the next value', () => {
    const tight = sanitizePublishedText('{"password": "hunter2","secret": "sk-live-ABC123"}');
    expect(tight).not.toContain('hunter2');
    expect(tight).not.toContain('sk-live-ABC123');
    expect(tight).toContain('REDACTED');

    const array = sanitizePublishedText('[{"password": "x"},{"token": "abc"}]');
    expect(array).not.toContain('"x"');
    expect(array).not.toContain('"abc"');
    expect(array).toContain('REDACTED');
  });

  it('preserves JSON structure while redacting a single value', () => {
    expect(sanitizePublishedText('{"password": "hunter2"}')).toBe(
      '\\{"password": \\[REDACTED\\]\\}',
    );
  });

  it('redacts names at the 500-character name bound', () => {
    const result = sanitizePublishedText(`${'A'.repeat(499)}_PASSWORD=hunter2`);
    expect(result).not.toContain('hunter2');
    expect(result).toContain('REDACTED');
  });

  it('handles keyword plus long whitespace without backtracking', () => {
    const start = performance.now();
    sanitizePublishedText('password' + ' '.repeat(199_992), { maxLength: 65535 });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('handles newline-heavy input without line-start backtracking', () => {
    const start = performance.now();
    sanitizePublishedText('\n'.repeat(200_000), { maxLength: 65535 });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('strips bidi and C1 control characters', () => {
    const result = sanitizePublishedText(
      'safe\u202Eevil\u009B\u061C\u200E\u200F\uFEFF\u00AD\u2060\u180E',
    );
    for (const character of [
      '\u202E',
      '\u009B',
      '\u061C',
      '\u200E',
      '\u200F',
      '\uFEFF',
      '\u00AD',
      '\u2060',
      '\u180E',
      '\u2061',
      '\u034F',
      '\u3164',
      '\uFE0F',
      '\u{F0000}',
      '\u{FFFFD}',
      '\u{100000}',
      '\u{10FFFD}',
    ]) {
      expect(result).not.toContain(character);
    }
    expect(sanitizePublishedText('pass\u2060word=hunter2')).not.toContain('hunter2');
    expect(sanitizePublishedText('pass\u200Bword=hunter2')).not.toContain('hunter2');
    expect(sanitizePublishedText('pass\u200Cword=hunter2')).not.toContain('hunter2');
    expect(sanitizePublishedText('pass\u200Dword=hunter2')).not.toContain('hunter2');
    expect(sanitizePublishedText('pass\u2061word=hunter2')).not.toContain('hunter2');
    expect(sanitizePublishedText('pass\u034Fword=hunter2')).not.toContain('hunter2');
    expect(sanitizePublishedText('pass\u{F0000}word=hunter2')).not.toContain('hunter2');
    expect(sanitizePublishedText('pass\u{100000}word=hunter2')).not.toContain('hunter2');
  });

  it('handles long keyword-free input without regex amplification', () => {
    const start = performance.now();
    sanitizePublishedText('a'.repeat(200_000), { maxLength: 65535 });
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('removes scheme URLs after markup decoding while preserving other redactions', () => {
    for (const input of [
      'custom+driver://host/path',
      'prefix https://example.test/path suffix',
      'https&#58;//example.test/path',
      'https\\://example.test/path',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).not.toContain('example.test');
      expect(result).not.toContain('host/path');
      expect(result).toContain('link removed');
    }
    const result = sanitizePublishedText('password=hunter2 <b>safe</b> mailto:user@example.test');
    expect(result).not.toContain('hunter2');
    expect(result).not.toContain('example.test');
    expect(result).toContain('REDACTED');
    expect(result).toContain('html removed');
  });

  it('preserves non-URL text when the scheme delimiter is absent or incomplete', () => {
    expect(sanitizePublishedText('protocol: and slash / and colon:/: remain')).toBe(
      'protocol: and slash / and colon:/: remain',
    );
    expect(sanitizePublishedText('prefix :// suffix')).toBe('prefix :// suffix');
  });

  it('does not split a surrogate pair when pre-bounding', () => {
    expect(sliceCodeUnits(`${'a'.repeat(4)}😀b`, 5)).toBe('aaaa');
  });

  it('rejects invalid bounds', () => {
    expect(() => sanitizePublishedText('x', { maxLength: 0 })).toThrow();
    expect(() => sanitizePublishedText('x', { maxLength: 1.5 })).toThrow();
  });
});

describe('owned removed-content boundaries', () => {
  const tail = '.PAYLOADsynthetic999.SIGNATUREsynthetic999';
  const nodes = [
    ['image', (value: string) => `![${value}](https://example.invalid/x)`],
    ['attribute', (value: string) => `<span title="${value}">`],
    ['comment', (value: string) => `<!--${value}-->`],
    ['href', (value: string) => `\\href{${value}}{}`],
  ] as const;
  it.each([
    'https://example.invalid/private',
    'someone@example.invalid',
    '![private](https://example.invalid/x)',
    '<span title="private">',
    '\\href{private}{}',
  ])('retains following evidence after a complete removed value: %s', (node) => {
    for (const header of ['password=', 'password= ', '"api_key": ', 'Bearer ']) {
      for (const sentinel of [
        ' SENTINEL evidence',
        ' {ordinary} SENTINEL',
        ' [ordinary] SENTINEL',
        ' "ordinary" SENTINEL',
        '\nSENTINEL evidence',
        '; token=nextSecret SENTINEL',
      ]) {
        const result = sanitizePublishedText(header + node + sentinel);
        expect(result).toContain('SENTINEL');
        expect(result).not.toContain('nextSecret');
        if (sentinel.includes('ordinary')) expect(result).toContain('ordinary');
      }
    }
  });
  it.each(nodes)('redacts a hidden installation anchor in %s', (_name, node) => {
    for (const body of ['Ab'.repeat(10), 'Ab'.repeat(300), 'Ab']) {
      const result = sanitizePublishedText(
        'before ' + node('ghs_' + body) + tail + ' SENTINEL evidence',
      );
      expect(result).not.toContain('PAYLOAD');
      expect(result).not.toContain('SIGNATURE');
      expect(result).toContain('SENTINEL');
    }
  });
  it.each(nodes)('recognizes every partial prefix boundary in %s', (_name, node) => {
    for (let start = 0; start < 4; start++) {
      for (let end = start + 1; end <= 4; end++) {
        const input =
          'ghs_'.slice(0, start) + node('ghs_'.slice(start, end)) + 'ghs_'.slice(end) + tail;
        const result = sanitizePublishedText('before ' + input + ' SENTINEL');
        expect(result).not.toContain('PAYLOAD');
        expect(result).not.toContain('SIGNATURE');
        expect(result).toContain('SENTINEL');
      }
    }
  });
  it.each(nodes)('does not bridge real whitespace after hidden content in %s', (_name, node) => {
    for (const gap of [' ', '\n', '\n\n']) {
      expect(
        sanitizePublishedText(node('ghs_' + 'Ab'.repeat(10)) + gap + 'PUBLICevidence'),
      ).toContain('PUBLICevidence');
    }
  });
  it('keeps the href label tail after disjoint credential ranges', () => {
    const result = sanitizePublishedText(
      '\\href{ghs_' + 'Ab'.repeat(100) + '}{' + tail + ' retained evidence} SENTINEL',
    );
    expect(result).not.toContain('PAYLOAD');
    expect(result).not.toContain('SIGNATURE');
    expect(result).toContain('retained evidence');
    expect(result).toContain('SENTINEL');
  });
  it('retains exact-length fixed credentials and generic partial values through removals', () => {
    for (const input of [
      'pass<img title="gap">word=secretValue SENTINEL',
      'password=pre<img title="gap">tail SENTINEL',
      'Bearer pre<img title="gap">tail SENTINEL',
      'AKIA12345678<img title="gap">12345678 SENTINEL',
      'ghp_' + 'a'.repeat(10) + '<img title="gap">' + 'b'.repeat(10) + ' SENTINEL',
    ]) {
      const result = sanitizePublishedText(input);
      expect(result).toContain('REDACTED');
      expect(result).not.toContain('secretValue');
      expect(result).not.toContain('pretail');
      expect(result).toContain('SENTINEL');
    }
  });
  it('does not turn literal syntax into owned hidden anchors', () => {
    for (const input of [
      '`![ghs_Ab](destination)` PUBLICevidence',
      '&lt;span title="ghs_Ab"&gt; PUBLICevidence',
      '\\![ghs_Ab](destination) PUBLICevidence',
      '&#92;href{ghs_Ab}{PUBLICevidence}',
      '![ghs_Ab][unresolved] PUBLICevidence',
    ])
      expect(sanitizePublishedText(input)).toContain('PUBLICevidence');
  });
  it('keeps candidate thresholds local and survives adjacent removals and non-BMP offsets', () => {
    const result = sanitizePublishedText(
      '😀 password=![x](https://example.invalid)<i title="y"> SENTINEL ' +
        nodes[0][1]('ghs_') +
        'abc short evidence ghs_' +
        'Ab'.repeat(100),
    );
    expect(result).toContain('SENTINEL');
    expect(result).toContain('abc short evidence');
    expect(result).toContain('😀');
  });
});

describe('removed recognition metadata transformations', () => {
  const tail = '.PAYLOADsynthetic999.SIGNATUREsynthetic999';
  it.each([
    '![g**hs**_Ab](https://example.invalid)' + tail,
    '<div title="ghs_Ab">' + tail + '</div>',
    '<span title="ghs_Ab"' + tail,
    '\\href{ghs_Ab}{<span title="public">' + tail + ' retained evidence}',
    '\\href{ghs_Ab}{' + tail + ' https://example.invalid retained evidence}',
    '\\href{ghs_Ab}{' + tail + ' someone@example.invalid retained evidence}',
    '😀![ghs_Ab](https://example.invalid)' + tail,
  ])('keeps the entire hidden-anchor continuation private: %s', (input) => {
    const result = sanitizePublishedText(input + ' SENTINEL');
    expect(result).not.toContain('PAYLOAD');
    expect(result).not.toContain('SIGNATURE');
    expect(result).toContain('SENTINEL');
    if (input.includes('retained evidence')) expect(result).toContain('retained evidence');
  });
  it('recognizes prefix fragments distributed across adjacent actual removals', () => {
    for (const input of [
      '![g](x)![h](x)![s](x)![_](x)' + tail,
      '<i title="g"><i title="h"><i title="s"><i title="_">' + tail,
      '![g](x)<i title="hs">![_](x)' + tail,
    ]) {
      const result = sanitizePublishedText(input + ' SENTINEL');
      expect(result).not.toContain('PAYLOAD');
      expect(result).not.toContain('SIGNATURE');
      expect(result).toContain('SENTINEL');
    }
  });
  it('does not bridge separate blocks or let compaction license unrelated short mentions', () => {
    const result = sanitizePublishedText(
      '![ghs_](https://example.invalid)short mention\n\nPUBLICevidence ghs_' + 'Ab'.repeat(100),
    );
    expect(result).toContain('short mention');
    expect(result).toContain('PUBLICevidence');
  });
  it('bounds recognition of a hidden anchor at parser clipping', () => {
    const input =
      'ordinary '.repeat(445) + '![ghs_Ab](https://example.invalid)' + tail + ' end '.repeat(300);
    const result = sanitizePublishedText(input, { maxLength: 10000 });
    expect(result).not.toContain('PAYLOAD');
    expect(result).not.toContain('SIGNATURE');
    expect(result).toContain('content omitted');
  });
});

describe('original target evidence in syntax-owned hrefs', () => {
  const tail = '.PAYLOADsynthetic999.SIGNATUREsynthetic999';
  it.each([
    ['ghs&#95;Ab', ''],
    ['g&#104;s_Ab', ''],
    ['ghs\\_Ab', ''],
    ['gh&#x200b;s_Ab', ''],
    ['ghs&#95;', 'Ab'],
    ['g&#104;', 's_Ab'],
    ['g&#x200b;h', 's_Ab'],
  ])(
    'redacts the entire continuation after an original encoded target: %s',
    (target, labelPrefix) => {
      const result = sanitizePublishedText(
        `\\href{${target}}{${labelPrefix}${tail} retained evidence} SENTINEL`,
      );
      expect(result).not.toContain('PAYLOAD');
      expect(result).not.toContain('SIGNATURE');
      expect(result).toContain('retained evidence');
      expect(result).toContain('SENTINEL');
    },
  );
  it.each(['&#92;href{ghs&#95;Ab}{', '\\href&#123;ghs&#95;Ab}{', '\\href{ghs&#95;Ab&#125;{'])(
    'does not turn decoded href punctuation into ownership: %s',
    (opener) => {
      const result = sanitizePublishedText(opener + tail + ' retained evidence} SENTINEL');
      expect(result).toContain('PAYLOAD');
      expect(result).toContain('SIGNATURE');
      expect(result).toContain('retained evidence');
      expect(result).not.toContain('link removed');
    },
  );
  it('keeps code punctuation from granting hidden-anchor ownership', () => {
    const result = sanitizePublishedText(
      '`\\href{ghs&#95;Ab}{' + tail + ' retained evidence}` SENTINEL',
    );
    expect(result).toContain('PAYLOAD');
    expect(result).toContain('SIGNATURE');
    expect(result).toContain('retained evidence');
    expect(result).not.toContain('link removed');
  });
});

describe('complete canonical recognition inside actual removals', () => {
  const tail = '.PAYLOADsynthetic999.SIGNATUREsynthetic999';
  const nodes = [
    ['href', (value: string) => `\\href{${value}}{}`],
    ['image', (value: string) => `![${value}](x)`],
    ['attribute', (value: string) => `<i title="${value}">`],
    ['comment', (value: string) => `<!--${value}-->`],
  ] as const;
  it.each(nodes)('applies whole private-marker cleanup before controls in %s', (_name, node) => {
    for (const digits of ['', '0', '42', '12345678901234567890']) {
      for (const [open, close] of [
        ['&#xE000;', '&#xE001;'],
        ['&#57344;', '&#57345;'],
        ['&#57344;', '&#xE001;'],
      ]) {
        for (const cf of ['', '&#x200b;', '&shy;']) {
          const marker = open + 'CTRQK' + digits + close;
          for (const [anchor, following] of [
            ['gh' + marker + cf + 's_Ab', tail],
            ['g' + marker + cf + 'h', 's_Ab' + tail],
          ] as const) {
            const result = sanitizePublishedText(node(anchor) + following + ' SENTINEL');
            expect(result).not.toContain('PAYLOAD');
            expect(result).not.toContain('SIGNATURE');
            expect(result).toContain('SENTINEL');
          }
        }
      }
    }
  });
  it.each(nodes)(
    'does not count private-marker interior bytes toward the body floor in %s',
    (_name, node) => {
      const marker = '&#xE000;CTRQK12345678901234567890&#xE001;';
      expect(sanitizePublishedText(node('ghs_Ab' + marker) + 'short SENTINEL')).toContain(
        'short SENTINEL',
      );
      expect(
        sanitizePublishedText(node('ghs_' + 'Ab'.repeat(9) + marker) + '9Q SENTINEL'),
      ).not.toContain('9Q');
    },
  );
  it('does not let private-marker deletion create syntax ownership', () => {
    for (const text of [
      '&#92;href{gh&#xE000;CTRQK0&#xE001;s_Ab}{',
      '\\hr&#xE000;CTRQK0&#xE001;ef{ghs_Ab}{',
      '\\href&#123;gh&#xE000;CTRQK0&#xE001;s_Ab}{',
    ]) {
      const result = sanitizePublishedText(text + tail + ' retained evidence} SENTINEL');
      expect(result).toContain('PAYLOAD');
      expect(result).toContain('retained evidence');
      expect(result).not.toContain('link removed');
    }
  });
});

describe('credential headers inside actual removals', () => {
  it.each([
    '<!--password=-->syntheticSecretTail9 SENTINEL',
    '<i title="password=">syntheticSecretTail9 SENTINEL',
    '<i title="password=">syntheticSecretTail9 "SENTINEL evidence"',
    '![password=](x)syntheticSecretTail9 SENTINEL',
    '\\href{password=}{}syntheticSecretTail9 SENTINEL',
    '<!--Bearer -->syntheticSecretTail9 SENTINEL',
    '<i title="Bearer ">syntheticSecretTail9 SENTINEL',
    'before\n\n<!-- -----BEGIN RSA PRIVATE KEY----- -->\nSYNTHETIC_PRIVATE_KEY_BODY_99\n-----END RSA PRIVATE KEY-----\n\nSENTINEL',
  ])('preserves credential privacy and unrelated evidence: %s', (input) => {
    const result = sanitizePublishedText(input).replace(/\\/g, '');
    expect(result).not.toContain('syntheticSecretTail9');
    expect(result).not.toContain('SYNTHETIC_PRIVATE_KEY_BODY_99');
    expect(result).not.toContain('END RSA PRIVATE KEY');
    expect(result).toContain('SENTINEL');
  });
});

describe('plain colon prose performance', () => {
  it.each([
    [1400, 4000],
    [18000, 65535],
  ])('preserves and bounds %s plain fields', (count, maxLength) => {
    const input = 'ordinary:x '.repeat(count);
    const start = process.cpuUsage();
    const output = sanitizePublishedText(input, { maxLength });
    const elapsed = process.cpuUsage(start);
    expect(output).toBe(input.slice(0, maxLength - 1) + '…');
    expect(elapsed.user + elapsed.system).toBeLessThan(1_000_000);
  });
});
