import { RepositoryPolicySchema } from '@ctr/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseRepositoryPolicyYaml } from '../src/repository-policy-yaml.js';

const message = 'Invalid repository policy YAML';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('repository policy YAML', () => {
  it('accepts YAML 1.2, Unicode, multiline text and the existing optional fields', () => {
    expect(
      parseRepositoryPolicyYaml(`schemaVersion: 1
agents: [reviewer]
paths:
  include: ['src/**']
  exclude: []
thresholds:
  minimumConfidence: 0.75
  requireVerifier: true
preset: { key: standard, version: '1.2.3' }
customInstructions: |
  Review café 🐈
  carefully.
`),
    ).toEqual({
      schemaVersion: 1,
      agents: ['reviewer'],
      paths: { include: ['src/**'], exclude: [] },
      thresholds: { minimumConfidence: 0.75, requireVerifier: true },
      preset: { key: 'standard', version: '1.2.3' },
      customInstructions: 'Review café 🐈\ncarefully.\n',
    });
    expect(parseRepositoryPolicyYaml('{"schemaVersion":1}')).toEqual({ schemaVersion: 1 });
    expect(parseRepositoryPolicyYaml('%YAML 1.2\n---\nschemaVersion: 1')).toEqual({
      schemaVersion: 1,
    });
  });

  it.each([
    null,
    1,
    '',
    '# comment only',
    '---\n',
    'schemaVersion: 1\n---\nschemaVersion: 1',
    'schemaVersion: [',
    '%YAML 1.1\n---\nschemaVersion: 1',
    'schemaVersion: 1\nschemaVersion: 1',
    'schemaVersion: 1\nagents: &a [reviewer]',
    'schemaVersion: 1\nagents: &a [reviewer]\nother: *a',
    'schemaVersion: !!int 1',
    'schemaVersion: ! 1',
    'schemaVersion: 1\nother: !unknown value',
    'schemaVersion: 1\n<<: {}',
    'schemaVersion: 1\n"<<": {}',
    'schemaVersion: 1\ntrue: x',
    'schemaVersion: 1\n? [a, b]\n: x',
    'schemaVersion: 1\n__proto__: {}',
    'schemaVersion: 1\nconstructor: {}',
    'schemaVersion: 1\nthresholds: { prototype: x }',
    'schemaVersion: 1\nthresholds: { maxReviewUnits: .inf }',
    'schemaVersion: 1\nthresholds: { maxReviewUnits: .nan }',
    'schemaVersion: 1\nthresholds: { maxReviewUnits: 9007199254740992 }',
    'schemaVersion: "1"',
    'schemaVersion: 1\nunknown: value',
    'schemaVersion: 1\npaths: { include: [src/**] }',
    'schemaVersion: 1\nthresholds: { requireVerifier: "true" }',
    'schemaVersion: 1\ncustomInstructions: "\\uD800"',
    'schemaVersion: 1\ncustomInstructions: "\ud800"',
    'schemaVersion: 1\ncustomInstructions: "\udc00"',
  ])('rejects invalid input with one sanitized error', (input) => {
    try {
      parseRepositoryPolicyYaml(input);
      throw new Error('unexpected success');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(message);
      expect((error as Error).cause).toBeUndefined();
    }
  });

  it.each(['LOG_TOKENS', 'LOG_STREAM'])(
    'decodes deterministically without logging or mutating %s',
    (flag) => {
      vi.stubEnv('LOG_TOKENS', '');
      vi.stubEnv('LOG_STREAM', '');
      vi.stubEnv(flag, '0'); // Even a nonempty false-looking string enables dependency logging.
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const dir = vi.spyOn(console, 'dir').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(parseRepositoryPolicyYaml('schemaVersion: 1')).toEqual({ schemaVersion: 1 });
      expect(() => parseRepositoryPolicyYaml('schemaVersion: [')).toThrow(message);
      expect(process.env[flag]).toBe('0');
      expect(log).not.toHaveBeenCalled();
      expect(dir).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    },
  );

  it.each(['', '...\n'])('rejects trailing directives after a document ending in %j', (end) => {
    for (const directive of [
      '%YAML 1.1',
      '%YAML 1.2',
      '%TAG !e! tag:example.com,2026:',
      '%YAML invalid',
      '%UNKNOWN x',
    ]) {
      expect(() => parseRepositoryPolicyYaml(`schemaVersion: 1\n${end}${directive}\n`)).toThrow(
        message,
      );
    }
  });

  it('allows directive-like text in scalar content and trailing comments', () => {
    expect(
      parseRepositoryPolicyYaml(
        'schemaVersion: 1\ncustomInstructions: "%YAML 1.1"\n...\n# %YAML 1.1\n',
      ),
    ).toEqual({ schemaVersion: 1, customInstructions: '%YAML 1.1' });
    expect(
      parseRepositoryPolicyYaml('schemaVersion: 1\ncustomInstructions: |\n  %YAML 1.1\n'),
    ).toEqual({ schemaVersion: 1, customInstructions: '%YAML 1.1\n' });
  });

  it('measures UTF-8 bytes, including multibyte characters, at the exact limit', () => {
    const prefix = 'schemaVersion: 1\n#';
    const atLimit = prefix + 'é'.repeat((512 * 1024 - prefix.length) / 2);
    expect(Buffer.byteLength(atLimit)).toBe(512 * 1024);
    expect(parseRepositoryPolicyYaml(atLimit)).toEqual({ schemaVersion: 1 });
    expect(() => parseRepositoryPolicyYaml(atLimit + 'x')).toThrow(message);
  });

  it('enforces node and depth limits before schema validation or conversion', () => {
    const validate = vi.spyOn(RepositoryPolicySchema, 'safeParse');
    // A sequence root plus scalar children; the schema rejects the root after the AST check.
    expect(() => parseRepositoryPolicyYaml(`[${Array(4095).fill('x').join(',')}]`)).toThrow(
      message,
    );
    expect(validate).toHaveBeenCalledTimes(1);
    validate.mockClear();
    expect(() => parseRepositoryPolicyYaml(`[${Array(4096).fill('x').join(',')}]`)).toThrow(
      message,
    );
    expect(validate).not.toHaveBeenCalled();
    const nested = (levels: number) => '['.repeat(levels) + 'x' + ']'.repeat(levels);
    expect(() => parseRepositoryPolicyYaml(nested(63))).toThrow(message);
    expect(validate).toHaveBeenCalledTimes(1);
    validate.mockClear();
    expect(() => parseRepositoryPolicyYaml(nested(64))).toThrow(message);
    expect(validate).not.toHaveBeenCalled();
  });

  it('rejects dangerous nodes before schema validation even in otherwise invalid fields', () => {
    const validate = vi.spyOn(RepositoryPolicySchema, 'safeParse');
    for (const input of [
      'schemaVersion: 1\nother: { constructor: x }',
      'schemaVersion: 1\nother: &a x',
      'schemaVersion: 1\nother: !!str x',
      'schemaVersion: 1\nother: .inf',
      'schemaVersion: 1\nother: { 1: x }',
    ]) {
      expect(() => parseRepositoryPolicyYaml(input)).toThrow(message);
      expect(validate).not.toHaveBeenCalled();
    }
  });
});
