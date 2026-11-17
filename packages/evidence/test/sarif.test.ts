import { describe, expect, it } from 'vitest';
import {
  NormalizationError,
  SARIF_MAX_BYTES,
  SARIF_MAX_RESULTS,
  normalizeSarif,
  type TrustedToolProvenance,
} from '../src/sarif.js';

const provenance: TrustedToolProvenance = {
  toolName: 'owned-scanner',
  toolVersion: '1.0',
  tier: 0,
};
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const result = () => ({
  ruleId: 'SEC001',
  level: 'error',
  message: { text: 'Untrusted value reaches a sink.' },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri: 'src/example.ts' },
        region: { startLine: 8, endLine: 11 },
      },
    },
  ],
});
const document = () => ({
  version: '2.1.0',
  runs: [{ tool: { driver: { name: 'owned-scanner', version: '1.0' } }, results: [result()] }],
});

function fails(input: Uint8Array, reason: NormalizationError['reason']): void {
  try {
    normalizeSarif(input, provenance);
    expect.fail('expected normalization failure');
  } catch (error) {
    expect(error).toBeInstanceOf(NormalizationError);
    expect((error as NormalizationError).reason).toBe(reason);
    expect((error as Error).message).toBe(`Evidence normalization ${reason}`);
  }
}

describe('bounded SARIF normalization', () => {
  it('records normalized rule, primary location, severity, message and trusted provenance', () => {
    expect(normalizeSarif(bytes(document()), provenance)).toEqual({
      format: 'sarif-2.1.0',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: 'owned-scanner', version: '1.0' },
      results: [
        {
          ruleId: 'SEC001',
          message: 'Untrusted value reaches a sink.',
          severity: 'high',
          path: 'src/example.ts',
          startLine: 8,
          endLine: 11,
        },
      ],
    });
  });

  it.each([
    ['error', 'high'],
    ['warning', 'medium'],
    ['note', 'low'],
    ['none', 'info'],
  ])('maps explicit SARIF %s severity to %s', (level, expected) => {
    const input = document();
    input.runs[0]!.results[0]!.level = level;
    expect(normalizeSarif(bytes(input), provenance).results[0]!.severity).toBe(expected);
  });

  it('accepts empty results without inventing a finding', () => {
    const input = document();
    input.runs[0]!.results = [];
    expect(normalizeSarif(bytes(input), provenance).results).toEqual([]);
  });

  it('defaults an absent end line to the positive start line', () => {
    const input = document();
    const region = input.runs[0]!.results[0]!.locations[0]!.physicalLocation.region;
    Reflect.deleteProperty(region, 'endLine');
    expect(normalizeSarif(bytes(input), provenance).results[0]!.endLine).toBe(8);
  });

  it('decodes relative percent-encoded repository filenames without fetching anything', () => {
    const input = document();
    input.runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation.uri = 'src/a%20b.ts';
    expect(normalizeSarif(bytes(input), provenance).results[0]!.path).toBe('src/a b.ts');
  });

  it.each([
    '/etc/passwd',
    '//host/share',
    '../secret',
    'src/../secret',
    'src/./file',
    'src//file',
    'src/',
    'C:/Windows/file',
    'file:///etc/passwd',
    'https://host/file',
    'src\\file',
    '%2e%2e/secret',
    '%2fetc/passwd',
    'src/%2e%2e/secret',
    'src/%252e%252e/file',
    'src/file?query',
    'src/file#fragment',
    'src/%00file',
    'src/%zzfile',
    'src/\ud800file',
  ])('rejects unsafe or ambiguous artifact path %s', (path) => {
    const input = document();
    input.runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation.uri = path;
    fails(bytes(input), 'invalid_sarif');
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '8', null])(
    'rejects invalid start line %s',
    (startLine) => {
      const input = document();
      Object.assign(input.runs[0]!.results[0]!.locations[0]!.physicalLocation.region, {
        startLine,
      });
      fails(bytes(input), 'invalid_sarif');
    },
  );

  it('rejects reversed spans', () => {
    const input = document();
    input.runs[0]!.results[0]!.locations[0]!.physicalLocation.region.endLine = 7;
    fails(bytes(input), 'invalid_sarif');
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '11', null])(
    'rejects invalid explicit end line %s',
    (endLine) => {
      const input = document();
      Object.assign(input.runs[0]!.results[0]!.locations[0]!.physicalLocation.region, { endLine });
      fails(bytes(input), 'invalid_sarif');
    },
  );

  it.each(['ruleId', 'level', 'locations', 'message'])('rejects missing required %s', (field) => {
    const input = document();
    Reflect.deleteProperty(input.runs[0]!.results[0]!, field);
    fails(bytes(input), 'invalid_sarif');
  });

  it.each(['pass', 'review', 'notApplicable', 'open', 'informational'])(
    'does not turn SARIF kind %s into a fail finding',
    (kind) => {
      const input = document();
      Object.assign(input.runs[0]!.results[0]!, { kind });
      fails(bytes(input), 'invalid_sarif');
    },
  );

  it('rejects suppressed results instead of losing suppression semantics', () => {
    const input = document();
    Object.assign(input.runs[0]!.results[0]!, { suppressions: [{ kind: 'inSource' }] });
    fails(bytes(input), 'invalid_sarif');
  });

  it.each([{ uriBaseId: 'SRCROOT' }, { index: 0 }])(
    'rejects unresolved artifact reference %s',
    (extra) => {
      const input = document();
      Object.assign(
        input.runs[0]!.results[0]!.locations[0]!.physicalLocation.artifactLocation,
        extra,
      );
      fails(bytes(input), 'invalid_sarif');
    },
  );

  it('rejects multiple primary locations rather than silently dropping them', () => {
    const input = document();
    input.runs[0]!.results[0]!.locations.push(input.runs[0]!.results[0]!.locations[0]!);
    fails(bytes(input), 'invalid_sarif');
  });

  it('ignores forged source/level properties and copies only trusted provenance', () => {
    const input = document();
    Object.assign(input, { source: 'runtime', evidenceLevel: 'runtime_verified', tier: 2 });
    Object.assign(input.runs[0]!.results[0]!, { evidenceLevel: 'runtime_verified' });
    const normalized = normalizeSarif(bytes(input), provenance);
    expect(normalized.source).toBe('static_tool');
    expect(normalized.evidenceLevel).toBe('static_tool');
    expect(normalized.tier).toBe(0);
    expect(normalized.results[0]).not.toHaveProperty('evidenceLevel');
  });

  it.each([
    { name: 'untrusted-tool', version: '1.0' },
    { name: 'owned-scanner', version: '2.0' },
  ])('rejects tool identity mismatch %s', (driver) => {
    const input = document();
    input.runs[0]!.tool.driver = driver;
    fails(bytes(input), 'invalid_provenance');
  });

  it.each([
    null,
    { toolName: '', toolVersion: '1.0', tier: 0 },
    { toolName: 'owned-scanner', toolVersion: '', tier: 0 },
    { toolName: 'owned-scanner', toolVersion: '1.0', tier: 3 },
    { toolName: 'owned-scanner\nsecret', toolVersion: '1.0', tier: 0 },
  ])('rejects invalid trusted provenance %s with fixed diagnostics', (value) => {
    expect(() => normalizeSarif(bytes(document()), value as TrustedToolProvenance)).toThrow(
      'Evidence normalization invalid_provenance',
    );
  });

  it('rejects invalid UTF-8 before replacement characters can alter source', () => {
    fails(new Uint8Array([0xc3, 0x28]), 'invalid_input');
  });

  it('bounds byte length before parsing', () => {
    fails(new Uint8Array(SARIF_MAX_BYTES + 1), 'size_limit');
  });

  it('accepts exactly 4 MiB including trailing JSON whitespace', () => {
    const input = bytes(document());
    const full = Buffer.alloc(SARIF_MAX_BYTES, ' ');
    input.copy(full);
    expect(normalizeSarif(full, provenance).results).toHaveLength(1);
  });

  it('rejects 25 nested containers before graph allocation', () => {
    fails(Buffer.from('['.repeat(25) + '0' + ']'.repeat(25)), 'depth_limit');
  });

  it('accepts 24 nested containers in unused metadata', () => {
    const input = document();
    // Root is level 1; 23 nested arrays reach the supported depth exactly.
    Object.assign(input, {
      metadata: JSON.parse('['.repeat(23) + '0' + ']'.repeat(23)) as unknown,
    });
    expect(normalizeSarif(bytes(input), provenance).results).toHaveLength(1);
  });

  it('does not count structural characters inside escaped JSON strings', () => {
    const input = document();
    input.runs[0]!.results[0]!.message.text = '\\"' + '[{'.repeat(100) + '\\';
    expect(normalizeSarif(bytes(input), provenance).results[0]!.message).toBe(
      input.runs[0]!.results[0]!.message.text,
    );
  });

  it.each(['', '{', '{"secret":"do-not-report",}', 'null', '[]'])(
    'uses fixed diagnostics for malformed document %s',
    (source) => {
      expect(() => normalizeSarif(Buffer.from(source), provenance)).toThrow(NormalizationError);
      try {
        normalizeSarif(Buffer.from(source), provenance);
      } catch (error) {
        expect((error as Error).message).not.toContain('do-not-report');
        expect((error as Error).cause).toBeUndefined();
      }
    },
  );

  it('requires supported SARIF version', () => {
    const input = document();
    input.version = '2.0.0';
    fails(bytes(input), 'unsupported_format');
  });

  it('bounds runs', () => {
    const input = document();
    input.runs = Array.from({ length: 11 }, () => document().runs[0]!);
    fails(bytes(input), 'invalid_sarif');
  });

  it('allows 2000 results but rejects 2001 across runs', () => {
    const input = document();
    input.runs[0]!.results = Array.from({ length: SARIF_MAX_RESULTS }, result);
    expect(normalizeSarif(bytes(input), provenance).results).toHaveLength(SARIF_MAX_RESULTS);
    input.runs.push(document().runs[0]!);
    fails(bytes(input), 'invalid_sarif');
  });

  it('returns frozen records without retaining mutable provenance references', () => {
    const trusted = { ...provenance };
    const normalized = normalizeSarif(bytes(document()), trusted);
    trusted.toolName = 'changed';
    expect(normalized.tool.name).toBe('owned-scanner');
    expect(Object.isFrozen(normalized)).toBe(true);
    expect(Object.isFrozen(normalized.tool)).toBe(true);
    expect(Object.isFrozen(normalized.results)).toBe(true);
    expect(Object.isFrozen(normalized.results[0])).toBe(true);
  });
});
