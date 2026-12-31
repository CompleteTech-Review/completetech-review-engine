import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  normalizeRuffChangeEvidence,
  type RuffChangeEvidence,
} from '../src/ruff-change-evidence.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';
import {
  accountRuffSuppressions,
  type RuffSuppressionReport,
} from '../src/ruff-suppression-accounting.js';
import type {
  MappedFileCorrespondence,
  RuffDiagnosticSnapshot,
  RuffExecutionProvenance,
} from '../src/ruff-diagnostic-regressions.js';

const tool: TrustedToolProvenance = { toolName: 'ruff', toolVersion: '0.11.4', tier: 0 };
const execution: RuffExecutionProvenance = {
  toolName: 'ruff',
  toolVersion: '0.11.4',
  tier: 0,
  configDigest: 'sha256:abcdef',
  executed: true,
};
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const diagnostic = (ruleId: string, path: string, startLine: number) => ({
  ruleId,
  level: 'warning' as const,
  message: { text: ruleId },
  locations: [{ physicalLocation: { artifactLocation: { uri: path }, region: { startLine } } }],
});

function snapshot(
  results: ReturnType<typeof diagnostic>[],
  changed: readonly ChangedFile[] = [],
): RuffDiagnosticSnapshot {
  const sarif = {
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'ruff', version: '0.11.4' } }, results }],
  };
  const report: RuffChangeEvidence = normalizeRuffChangeEvidence(bytes(sarif), tool, changed);
  return { report, status: 'complete', provenance: execution };
}

function report(
  s: RuffDiagnosticSnapshot,
  disabled: boolean,
  scopes: RuffSuppressionReport['scopes'] = [],
  headSha = 'head',
): RuffSuppressionReport {
  return {
    snapshot: s,
    headSha,
    files: ['src/a.py'],
    rules: ['F401', 'E501'],
    suppressionDisabled: disabled,
    scopes,
  };
}

const mapping: MappedFileCorrespondence = {
  basePath: 'src/a.py',
  headPath: 'src/a.py',
  lineRanges: [{ baseStart: 1, baseEnd: 40, headStart: 5, headEnd: 44 }],
};

describe('accountRuffSuppressions', () => {
  it('attributes inline and file-level suppression after line shifts, retaining same-line multiplicity', () => {
    const base = snapshot([diagnostic('F401', 'src/a.py', 10), diagnostic('E501', 'src/a.py', 10)]);
    const ordinary = snapshot([]);
    const disabled = snapshot([
      diagnostic('F401', 'src/a.py', 14),
      diagnostic('E501', 'src/a.py', 14),
    ]);
    const result = accountRuffSuppressions({
      base,
      ordinaryHead: report(ordinary, false, [
        { kind: 'inline', path: 'src/a.py', line: 14, ruleIds: ['F401'] },
        { kind: 'file', path: 'src/a.py', ruleIds: ['E501'] },
      ]),
      suppressionDisabledHead: report(disabled, true),
      correspondence: [mapping],
    });
    expect(result).toMatchObject({ comparable: true, counts: { suppressed: 2, fixed: 0 } });
    if (result.comparable)
      expect(
        result.suppressed.map(({ ruleId, kind, startLine }) => [ruleId, kind, startLine]),
      ).toEqual([
        ['E501', 'file', 14],
        ['F401', 'inline', 14],
      ]);
  });

  it('calls a finding fixed only when it is absent from both paired head observations', () => {
    const base = snapshot([diagnostic('F401', 'src/a.py', 10), diagnostic('E501', 'src/a.py', 11)]);
    const ordinary = snapshot([]);
    const disabled = snapshot([diagnostic('F401', 'src/a.py', 14)]);
    const result = accountRuffSuppressions({
      base,
      ordinaryHead: report(ordinary, false, [
        { kind: 'inline', path: 'src/a.py', line: 15, ruleIds: ['E501'] },
      ]),
      suppressionDisabledHead: report(disabled, true),
      correspondence: [mapping],
    });
    expect(result).toMatchObject({ comparable: true, counts: { suppressed: 0, fixed: 1 } });
  });

  it('rejects stale heads and incomplete file or rule rosters without attributing', () => {
    const base = snapshot([diagnostic('F401', 'src/a.py', 10)]);
    const empty = snapshot([]);
    const common = {
      base,
      ordinaryHead: report(empty, false),
      suppressionDisabledHead: report(empty, true),
      correspondence: [mapping],
    };
    expect(
      accountRuffSuppressions({
        ...common,
        suppressionDisabledHead: report(empty, true, [], 'other-head'),
      }),
    ).toMatchObject({ comparable: false, reason: 'roster_mismatch' });
    expect(
      accountRuffSuppressions({ ...common, ordinaryHead: { ...report(empty, false), files: [] } }),
    ).toMatchObject({ comparable: false, reason: 'roster_mismatch' });
    expect(
      accountRuffSuppressions({
        ...common,
        ordinaryHead: { ...report(empty, false), rules: ['F401'] },
      }),
    ).toMatchObject({ comparable: false, reason: 'roster_mismatch' });
  });

  it('does not call findings fixed when either report is partial', () => {
    const base = snapshot([diagnostic('F401', 'src/a.py', 10)]);
    const partial = { ...snapshot([]), status: 'partial' as const };
    const disabled = snapshot([]);
    const result = accountRuffSuppressions({
      base,
      ordinaryHead: report(partial, false),
      suppressionDisabledHead: report(disabled, true),
      correspondence: [mapping],
    });
    expect(result).toMatchObject({
      comparable: false,
      reason: 'partial_report',
      counts: { fixed: 0 },
    });
  });

  it('rejects malformed source scopes and never attributes without a matching scope', () => {
    const base = snapshot([diagnostic('F401', 'src/a.py', 10)]);
    const ordinary = snapshot([]);
    const disabled = snapshot([diagnostic('F401', 'src/a.py', 14)]);
    const input = {
      base,
      ordinaryHead: report(ordinary, false),
      suppressionDisabledHead: report(disabled, true),
      correspondence: [mapping],
    };
    expect(accountRuffSuppressions(input)).toMatchObject({
      comparable: true,
      counts: { suppressed: 0, fixed: 0 },
    });
    expect(() =>
      accountRuffSuppressions({
        ...input,
        ordinaryHead: {
          ...report(ordinary, false),
          scopes: [{ kind: 'inline', path: '../a.py', line: 14, ruleIds: ['F401'] }],
        },
      }),
    ).toThrow(NormalizationError);
  });
});
