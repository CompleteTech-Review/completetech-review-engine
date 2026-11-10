import { describe, expect, it } from 'vitest';
import {
  extractAnchors,
  FingerprintAnchorError,
  validateAnchorFiles,
} from '../src/fingerprint-anchor.js';

describe('source anchors', () => {
  const path = 'src/a.ts';
  it('preserves an eval anchor when a comment moves the call', async () => {
    const before = [{ path, content: 'export const run = (x: string) => eval(x);\n' }];
    const after = [
      { path, content: '// unrelated\n\nexport const run = (x: string) => eval ( x );\n' },
    ];
    const [a] = await extractAnchors(before, [{ file: path, rule: 'security/no-eval', line: 1 }]);
    const [b] = await extractAnchors(after, [{ file: path, rule: 'security/no-eval', line: 3 }]);
    expect(a?.anchor).toBe(b?.anchor);
    expect(b?.line).toBe(3);
  });
  it('rejects repeated source anchors even when only one is requested', async () => {
    const files = [{ path, content: 'function f(x: string) { eval(x); eval(x); }' }];
    await expect(
      extractAnchors(files, [{ file: path, rule: 'security/no-eval', line: 1, column: 25 }]),
    ).rejects.toBeInstanceOf(FingerprintAnchorError);
  });
  it('rejects duplicate paths and oversized sources without revealing content', () => {
    expect(() =>
      validateAnchorFiles([
        { path, content: '' },
        { path, content: '' },
      ]),
    ).toThrow('INVALID_INPUT');
    expect(() => validateAnchorFiles([{ path, content: 'x'.repeat(1024 * 1024 + 1) }])).toThrow(
      'RESOURCE_LIMIT',
    );
  });
  it('preserves literals and named scopes and rejects same-line ambiguity', async () => {
    const files = [
      { path, content: 'function a() { eval("a b"); }\nfunction b() { eval("ab"); }' },
    ];
    const anchors = await extractAnchors(files, [
      { file: path, rule: 'security/no-eval', line: 1 },
      { file: path, rule: 'security/no-eval', line: 2 },
    ]);
    expect(anchors[0]?.anchor).not.toBe(anchors[1]?.anchor);
    await expect(
      extractAnchors(
        [{ path, content: 'function f() { eval(1); eval(2); }' }],
        [{ file: path, rule: 'security/no-eval', line: 1 }],
      ),
    ).rejects.toThrow('UNANCHORABLE');
  });
  it('ignores comment and string false positives, but detects a real eval call', async () => {
    const files = [
      { path, content: '// eval(1)\nconst s = "eval(2)";\nfunction f() { return eval(3); }' },
    ];
    const [anchor] = await extractAnchors(files, [{ file: path, rule: 'security/no-eval' }], true);
    expect(anchor?.line).toBe(3);
  });
  it('retains ASI return semantics and rejects unsupported syntax', async () => {
    const [a] = await extractAnchors(
      [{ path, content: 'function f() { return 1; }' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    const [b] = await extractAnchors(
      [{ path, content: 'function f() { return\n1; }' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    expect(a?.anchor).not.toBe(b?.anchor);
    await expect(
      extractAnchors(
        [{ path, content: 'function f() { return eval(() => 1); }' }],
        [{ file: path, rule: 'security/no-eval', line: 1 }],
      ),
    ).rejects.toThrow('UNANCHORABLE');
  });
  it('uses stable discriminators instead of positional ordinals for repeated anchors', async () => {
    const files = [{ path, content: 'function f(x) { eval(x); eval(x); }' }];
    const [a] = await extractAnchors(files, [
      {
        file: path,
        rule: 'security/no-eval',
        line: 1,
        column: 17,
        discriminator: 'first-condition',
      },
    ]);
    const [b] = await extractAnchors(files, [
      {
        file: path,
        rule: 'security/no-eval',
        line: 1,
        column: 26,
        discriminator: 'second-condition',
      },
    ]);
    expect(a?.anchor).toBe(b?.anchor);
    expect(a?.discriminator).not.toBe(b?.discriminator);
  });
  it('distinguishes array holes and optional access', async () => {
    const [a] = await extractAnchors(
      [{ path, content: 'function f() { return eval([,1]); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    const [b] = await extractAnchors(
      [{ path, content: 'function f() { return eval([1]); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    const [c] = await extractAnchors(
      [{ path, content: 'function f() { return eval(a?.b); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    const [d] = await extractAnchors(
      [{ path, content: 'function f() { return eval(a.b); }' }],
      [{ file: path, rule: 'security/no-eval', line: 1 }],
    );
    expect(a?.anchor).not.toBe(b?.anchor);
    expect(c?.anchor).not.toBe(d?.anchor);
  });
  it('rejects malformed locations and source without exposing content', async () => {
    const secret = 'SENTINEL_PRIVATE_CONTENT';
    for (const files of [
      [{ path, content: 'function (' + secret }],
      [{ path, content: `function f() { eval("${secret}"); }` }],
    ]) {
      const error = await extractAnchors(files, [
        { file: path, rule: 'security/no-eval', line: 99 },
      ]).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(FingerprintAnchorError);
      expect(String(error)).not.toContain(secret);
      expect(String(error)).not.toContain(path);
    }
  });
  it('bounds concurrent worker admission and settles every admitted request', async () => {
    const files = [{ path, content: 'function f() { return eval(1); }' }];
    const pending = Array.from({ length: 5 }, () =>
      extractAnchors(files, [{ file: path, rule: 'security/no-eval', line: 1 }]),
    );
    const results = await Promise.allSettled(pending);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(4);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
  });
  it('distinguishes variable declaration kinds', async () => {
    const [a] = await extractAnchors(
      [{ path, content: 'const value = 1;' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    const [b] = await extractAnchors(
      [{ path, content: 'let value = 1;' }],
      [{ file: path, rule: 'generic', line: 1 }],
    );
    expect(a?.anchor).not.toBe(b?.anchor);
  });
});
