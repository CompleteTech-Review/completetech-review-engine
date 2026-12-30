import { describe, expect, it } from 'vitest';
import {
  projectValeProseEvidence,
  VALE_MAX_FILES,
  VALE_MAX_OBSERVATIONS,
  VALE_PROSE_EVIDENCE_VERSION,
  type ValeExecutionMetadata,
} from '../src/vale-prose-evidence.js';

const completedExecution: ValeExecutionMetadata = {
  status: 'completed',
  tool: 'vale',
  toolVersion: '3.9.5',
};

const failedExecution: ValeExecutionMetadata = {
  status: 'failed',
  tool: 'vale',
  toolVersion: '3.9.5',
};

describe('Vale prose evidence projector', () => {
  it('preserves multiple checks on one line and classifies changed vs unchanged paragraphs', () => {
    const result = projectValeProseEvidence(completedExecution, {
      files: [
        { path: 'docs/guide.md', status: 'reviewed' },
        { path: 'README.md', status: 'reviewed' },
      ],
      changedFiles: [{ path: 'docs/guide.md', lines: [{ start: 10, end: 14 }] }],
      observations: [
        { check: 'Google.Passive', severity: 'warning', path: 'docs/guide.md', line: 12 },
        { check: 'Vale.Spelling', severity: 'error', path: 'docs/guide.md', line: 12 },
        { check: 'write-good.Weasel', severity: 'suggestion', path: 'docs/guide.md', line: 28 },
        { check: 'Google.Heading', severity: 'warning', path: 'README.md', line: 3 },
      ],
    });

    expect(result).toEqual({
      validatorVersion: VALE_PROSE_EVIDENCE_VERSION,
      tool: 'vale',
      toolVersion: '3.9.5',
      status: 'findings',
      evidenceLevel: 'static_tool',
      files: [
        { path: 'README.md', status: 'reviewed', evidenceLevel: 'static_tool' },
        { path: 'docs/guide.md', status: 'reviewed', evidenceLevel: 'static_tool' },
      ],
      findings: [
        {
          check: 'Google.Heading',
          severity: 'warning',
          path: 'README.md',
          line: 3,
          change: 'unchanged_file',
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
        {
          check: 'Google.Passive',
          severity: 'warning',
          path: 'docs/guide.md',
          line: 12,
          change: 'changed_line',
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
        {
          check: 'Vale.Spelling',
          severity: 'error',
          path: 'docs/guide.md',
          line: 12,
          change: 'changed_line',
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
        {
          check: 'write-good.Weasel',
          severity: 'suggestion',
          path: 'docs/guide.md',
          line: 28,
          change: 'changed_file',
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
      summary: {
        reviewedFiles: 2,
        skippedFiles: 0,
        failedFiles: 0,
        findings: 4,
        duplicatesRemoved: 0,
        discardedObservations: 0,
      },
    });
  });

  it('deduplicates exact duplicate observations while keeping distinct severities or checks', () => {
    const result = projectValeProseEvidence(completedExecution, {
      files: [{ path: 'docs/guide.md', status: 'reviewed' }],
      changedFiles: [{ path: 'docs/guide.md', lines: [{ start: 5, end: 5 }] }],
      observations: [
        { check: 'Vale.Spelling', severity: 'error', path: 'docs/guide.md', line: 5 },
        { check: 'Vale.Spelling', severity: 'error', path: 'docs/guide.md', line: 5 },
        { check: 'Vale.Spelling', severity: 'warning', path: 'docs/guide.md', line: 5 },
      ],
    });

    expect(result.findings).toHaveLength(2);
    expect(result.summary.findings).toBe(2);
    expect(result.summary.duplicatesRemoved).toBe(1);
  });

  it('omits prose, matched text and replacement suggestions from projected output', () => {
    const input = {
      files: [{ path: 'docs/guide.md', status: 'reviewed' as const }],
      changedFiles: [{ path: 'docs/guide.md', lines: [{ start: 2, end: 4 }] }],
      observations: [
        {
          check: 'Vale.Spelling',
          severity: 'error' as const,
          path: 'docs/guide.md',
          line: 3,
          message: 'Did you really mean "teh" on the secret line?',
          match: 'teh',
          matchedText: 'teh',
          action: { name: 'replace', params: ['the'] },
          suggestions: ['the'],
          lineText: 'This private paragraph must never appear in output.',
        },
      ],
    };
    const before = structuredClone(input);
    const result = projectValeProseEvidence(completedExecution, input);
    const serialized = JSON.stringify(result);

    expect(input).toEqual(before);
    expect(serialized).not.toContain('teh');
    expect(serialized).not.toContain('private paragraph');
    expect(serialized).not.toContain('suggestions');
    expect(serialized).not.toContain('replace');
  });

  it('keeps clean coverage distinct from skipped files, failed files, empty inventory and failed execution', () => {
    const clean = projectValeProseEvidence(completedExecution, {
      files: [{ path: 'docs/guide.md', status: 'reviewed' }],
      changedFiles: [],
      observations: [],
    });
    expect(clean.status).toBe('clean');
    expect(clean.evidenceLevel).toBe('static_tool');

    const withSkipped = projectValeProseEvidence(completedExecution, {
      files: [
        { path: 'docs/guide.md', status: 'reviewed' },
        { path: 'docs/generated.md', status: 'skipped' },
      ],
      changedFiles: [],
      observations: [],
    });
    expect(withSkipped.status).toBe('incomplete');
    expect(withSkipped.evidenceLevel).toBeNull();
    expect(withSkipped.files).toEqual([
      { path: 'docs/generated.md', status: 'skipped', evidenceLevel: null },
      { path: 'docs/guide.md', status: 'reviewed', evidenceLevel: 'static_tool' },
    ]);
    expect(withSkipped.summary.skippedFiles).toBe(1);

    const withFailedFile = projectValeProseEvidence(completedExecution, {
      files: [
        { path: 'docs/guide.md', status: 'reviewed' },
        { path: 'docs/broken.md', status: 'failed' },
      ],
      changedFiles: [],
      observations: [],
    });
    expect(withFailedFile.status).toBe('incomplete');
    expect(withFailedFile.evidenceLevel).toBeNull();
    expect(withFailedFile.summary.failedFiles).toBe(1);

    const empty = projectValeProseEvidence(completedExecution, {
      files: [],
      changedFiles: [],
      observations: [],
    });
    expect(empty.status).toBe('incomplete');
    expect(empty.evidenceLevel).toBeNull();

    const failedRun = projectValeProseEvidence(failedExecution, {
      files: [{ path: 'docs/guide.md', status: 'reviewed' }],
      changedFiles: [],
      observations: [{ check: 'Vale.Spelling', severity: 'error', path: 'docs/guide.md', line: 1 }],
    });
    expect(failedRun.status).toBe('failed');
    expect(failedRun.evidenceLevel).toBeNull();
    expect(failedRun.files).toEqual([
      { path: 'docs/guide.md', status: 'reviewed', evidenceLevel: null },
    ]);
    expect(failedRun.findings).toEqual([]);
    expect(failedRun.summary.discardedObservations).toBe(1);
    expect(JSON.stringify(failedRun)).not.toContain('static_tool');
  });

  it('rejects absent, unpinned or mismatched execution metadata without echoing values', () => {
    const input = { files: [], changedFiles: [], observations: [] };
    for (const badExecution of [
      { status: 'completed', tool: 'vale' },
      { status: 'completed', tool: 'vale', toolVersion: '' },
      { status: 'completed', tool: 'vale', toolVersion: 'latest' },
      { status: 'completed', tool: 'vale', toolVersion: '3.9.5\n' },
      { status: 'completed', tool: 'markdownlint', toolVersion: '3.9.5' },
      { status: 'skipped', tool: 'vale', toolVersion: '3.9.5' },
      null,
    ]) {
      expect(() => projectValeProseEvidence(badExecution as never, input)).toThrow(
        'invalid normalized input',
      );
    }
  });

  it('rejects invalid paths, malformed coordinates and observations targeting non-reviewed files', () => {
    const baseFiles = [{ path: 'docs/guide.md', status: 'reviewed' as const }];
    for (const badPath of [
      '',
      '/abs/docs/guide.md',
      './docs/guide.md',
      '../secret.md',
      'docs\\guide.md',
      'docs/a:b.md',
      'docs/bad\u0000.md',
      `${'a'.repeat(513)}.md`,
    ]) {
      expect(() =>
        projectValeProseEvidence(completedExecution, {
          files: [{ path: badPath, status: 'reviewed' }],
          changedFiles: [],
          observations: [],
        }),
      ).toThrow('invalid normalized input');
    }

    for (const badLine of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '3', null]) {
      expect(() =>
        projectValeProseEvidence(completedExecution, {
          files: baseFiles,
          changedFiles: [],
          observations: [
            {
              check: 'Vale.Spelling',
              severity: 'error',
              path: 'docs/guide.md',
              line: badLine as number,
            },
          ],
        }),
      ).toThrow('invalid normalized input');
    }

    expect(() =>
      projectValeProseEvidence(completedExecution, {
        files: [{ path: 'docs/skipped.md', status: 'skipped' }],
        changedFiles: [],
        observations: [
          { check: 'Vale.Spelling', severity: 'error', path: 'docs/skipped.md', line: 1 },
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectValeProseEvidence(completedExecution, {
        files: baseFiles,
        changedFiles: [],
        observations: [
          { check: 'Vale.Spelling', severity: 'error', path: 'docs/unknown.md', line: 1 },
        ],
      }),
    ).toThrow('invalid normalized input');
  });

  it('rejects oversized reports and sparse arrays', () => {
    expect(() =>
      projectValeProseEvidence(completedExecution, {
        files: Array.from({ length: VALE_MAX_FILES + 1 }, (_, i) => ({
          path: `docs/f-${i}.md`,
          status: 'reviewed' as const,
        })),
        changedFiles: [],
        observations: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectValeProseEvidence(completedExecution, {
        files: [{ path: 'docs/guide.md', status: 'reviewed' }],
        changedFiles: [],
        observations: Array.from({ length: VALE_MAX_OBSERVATIONS + 1 }, (_, i) => ({
          check: 'Vale.Spelling',
          severity: 'warning' as const,
          path: 'docs/guide.md',
          line: i + 1,
        })),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      projectValeProseEvidence(completedExecution, {
        files: [{ path: 'docs/guide.md', status: 'reviewed' }],
        changedFiles: [],
        observations: new Array(1),
      }),
    ).toThrow('invalid normalized input');
  });

  it('accepts pinned prerelease and build metadata versions and returns deterministic output', () => {
    const execution: ValeExecutionMetadata = {
      status: 'completed',
      tool: 'vale',
      toolVersion: '3.9.5-rc.1+build.42',
    };
    const input = {
      files: [
        { path: 'docs/z.md', status: 'reviewed' as const },
        { path: 'docs/a.md', status: 'reviewed' as const },
      ],
      changedFiles: [],
      observations: [
        { check: 'Vale.B', severity: 'warning' as const, path: 'docs/z.md', line: 4 },
        { check: 'Vale.A', severity: 'error' as const, path: 'docs/a.md', line: 2 },
      ],
    };
    const first = projectValeProseEvidence(execution, input);
    const second = projectValeProseEvidence(execution, input);
    expect(first).toEqual(second);
    expect(first.toolVersion).toBe('3.9.5-rc.1+build.42');
    expect(first.files.map((file) => file.path)).toEqual(['docs/a.md', 'docs/z.md']);
    expect(first.findings.map((finding) => finding.path)).toEqual(['docs/a.md', 'docs/z.md']);
  });
});
