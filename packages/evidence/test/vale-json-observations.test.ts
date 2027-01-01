import { describe, expect, it } from 'vitest';
import { projectValeJsonObservations } from '../src/vale-json-observations.js';

const execution = { status: 'completed', tool: 'vale', toolVersion: '3.9.5' } as const;
const files = [
  { path: 'docs/a.md', status: 'reviewed' },
  { path: 'docs/empty.md', status: 'reviewed' },
  { path: 'docs/skip.md', status: 'skipped' },
  { path: 'docs/fail.md', status: 'failed' },
] as const;

describe('Vale JSON observation adapter', () => {
  it('maps a bounded file alert map through the projector with exact static evidence and changed lines', () => {
    const result = projectValeJsonObservations(
      execution,
      files,
      {
        'docs/a.md': [
          { Check: 'Vale.Spelling', Severity: 'error', Line: 4, Message: 'private excerpt' },
          { Check: 'Google.Passive', Severity: 'warning', Line: 9, Action: { Name: 'replace' } },
        ],
        'docs/empty.md': [],
      },
      [{ path: 'docs/a.md', lines: [{ start: 4, end: 4 }] }],
    );

    expect(result.status).toBe('incomplete');
    expect(result.files).toEqual([
      { path: 'docs/a.md', status: 'reviewed', evidenceLevel: 'static_tool' },
      { path: 'docs/empty.md', status: 'reviewed', evidenceLevel: 'static_tool' },
      { path: 'docs/fail.md', status: 'failed', evidenceLevel: null },
      { path: 'docs/skip.md', status: 'skipped', evidenceLevel: null },
    ]);
    expect(result.findings).toEqual([
      {
        check: 'Vale.Spelling',
        severity: 'error',
        path: 'docs/a.md',
        line: 4,
        change: 'changed_line',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        check: 'Google.Passive',
        severity: 'warning',
        path: 'docs/a.md',
        line: 9,
        change: 'changed_file',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('private excerpt');
    expect(JSON.stringify(result)).not.toContain('replace');
  });

  it('rejects missing reviewed-file coverage and alerts outside the supplied inventory', () => {
    expect(() => projectValeJsonObservations(execution, files, { 'docs/a.md': [] }, [])).toThrow(
      'invalid Vale JSON observations',
    );
    expect(() =>
      projectValeJsonObservations(
        execution,
        files,
        {
          'docs/a.md': [],
          'docs/empty.md': [],
          'docs/other.md': [],
        },
        [],
      ),
    ).toThrow('invalid Vale JSON observations');
  });

  it('rejects excess alerts and malformed checks, severities, and coordinates', () => {
    expect(() =>
      projectValeJsonObservations(
        execution,
        files,
        {
          'docs/a.md': Array.from({ length: 2001 }, () => ({
            Check: 'Vale.Spelling',
            Severity: 'error',
            Line: 1,
          })),
          'docs/empty.md': [],
        },
        [],
      ),
    ).toThrow('invalid Vale JSON observations');
    for (const alert of [
      { Check: '', Severity: 'error', Line: 1 },
      { Check: 'Vale.Spelling', Severity: 'fatal', Line: 1 },
      { Check: 'Vale.Spelling', Severity: 'error', Line: 0 },
      { Check: 'Vale.Spelling', Severity: 'error', Line: 1.2 },
    ]) {
      expect(() =>
        projectValeJsonObservations(
          execution,
          files,
          {
            'docs/a.md': [alert],
            'docs/empty.md': [],
          },
          [],
        ),
      ).toThrow('invalid Vale JSON observations');
    }
  });

  it('does not infer completed execution from an empty object', () => {
    expect(() =>
      projectValeJsonObservations(
        {} as never,
        files,
        {
          'docs/a.md': [],
          'docs/empty.md': [],
        },
        [],
      ),
    ).toThrow('invalid Vale JSON observations');
  });
});
