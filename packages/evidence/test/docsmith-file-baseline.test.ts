import { describe, expect, it } from 'vitest';
import {
  composeDocSmithFileBaseline,
  type DocSmithBaselineInput,
} from '../src/docsmith-file-baseline.js';

const base = (): DocSmithBaselineInput => ({
  inventory: ['docs/a.md', 'docs/b.md'],
  changedFiles: [{ path: 'docs/a.md', lines: [{ start: 4, end: 4 }] }],
  markdownlint: {
    execution: 'completed',
    provenance: { toolName: 'markdownlint', toolVersion: '0.35.0', tier: 0 },
    files: [
      { path: 'docs/a.md', status: 'reviewed' },
      { path: 'docs/b.md', status: 'reviewed' },
    ],
    diagnostics: [
      { path: 'docs/a.md', ruleId: 'MD022', startLine: 4 },
      { path: 'docs/a.md', ruleId: 'MD026', startLine: 4 },
    ],
  },
  vale: {
    execution: 'completed',
    toolVersion: '3.9.5',
    files: [
      { path: 'docs/a.md', status: 'reviewed' },
      { path: 'docs/b.md', status: 'reviewed' },
    ],
    observations: [{ path: 'docs/a.md', check: 'Vale.Spelling', severity: 'warning', line: 4 }],
  },
});

describe('DocSmith shared Markdown file baseline', () => {
  it('joins both tools at a shared location, retaining separate rules and change classification', () => {
    const result = composeDocSmithFileBaseline(base());
    expect(result.files).toEqual([
      { path: 'docs/a.md', markdownlint: 'reviewed', vale: 'reviewed' },
      { path: 'docs/b.md', markdownlint: 'reviewed', vale: 'reviewed' },
    ]);
    expect(result.markdownlint.status).toBe('findings');
    expect(
      result.markdownlint.evidence.diagnostics.map((item) => [item.ruleId, item.change]),
    ).toEqual([
      ['MD022', 'changed_line'],
      ['MD026', 'changed_line'],
    ]);
    expect(result.vale.status).toBe('findings');
    expect(result.vale.evidence.findings[0]).toMatchObject({
      check: 'Vale.Spelling',
      severity: 'warning',
      line: 4,
      change: 'changed_line',
    });
  });

  it('is deterministic when inventories and reports are reordered', () => {
    const first = base();
    const original = base();
    const second: DocSmithBaselineInput = {
      ...original,
      inventory: [...original.inventory!].reverse(),
      markdownlint: {
        ...original.markdownlint,
        files: [...original.markdownlint.files!].reverse(),
        diagnostics: [...original.markdownlint.diagnostics!].reverse(),
      },
      vale: {
        ...original.vale,
        files: [...original.vale.files!].reverse(),
        observations: [...original.vale.observations!].reverse(),
      },
    };
    expect(composeDocSmithFileBaseline(first)).toEqual(composeDocSmithFileBaseline(second));
  });

  it('keeps a clean file distinct from incomplete coverage when one tool skips it', () => {
    const original = base();
    const input: DocSmithBaselineInput = {
      ...original,
      markdownlint: { ...original.markdownlint, diagnostics: [] },
      vale: {
        ...original.vale,
        observations: [],
        files: [
          { path: 'docs/a.md', status: 'reviewed' },
          { path: 'docs/b.md', status: 'skipped' },
        ],
      },
    };
    const result = composeDocSmithFileBaseline(input);
    expect(result.markdownlint.status).toBe('clean');
    expect(result.vale.status).toBe('incomplete');
    expect(result.files[1]).toEqual({
      path: 'docs/b.md',
      markdownlint: 'reviewed',
      vale: 'skipped',
    });
    expect(result.markdownlint.evidence.status).toBe('clean');
  });

  it('does not expose clean status from a partial markdownlint inventory', () => {
    const original = base();
    const input: DocSmithBaselineInput = {
      ...original,
      markdownlint: {
        ...original.markdownlint,
        files: [
          { path: 'docs/a.md', status: 'reviewed' },
          { path: 'docs/b.md', status: 'skipped' },
        ],
        diagnostics: [],
      },
    };
    const result = composeDocSmithFileBaseline(input);
    expect(result.markdownlint.status).toBe('incomplete');
    expect(result.markdownlint.evidence.status).toBe('unavailable');
    expect(result.markdownlint.evidence.coverage).toBe('unavailable');
    expect(result.markdownlint.evidence).not.toHaveProperty('evidenceLevel');
  });

  it('keeps markdownlint unavailable when a completed run omits diagnostics', () => {
    const original = base();
    const { diagnostics: _diagnostics, ...markdownlint } = original.markdownlint;
    const result = composeDocSmithFileBaseline({ ...original, markdownlint });

    expect(result.markdownlint.status).toBe('unavailable');
    expect(result.markdownlint.evidence.status).toBe('unavailable');
    expect(result.markdownlint.evidence.coverage).toBe('unavailable');
    expect(result.markdownlint.evidence).not.toHaveProperty('evidenceLevel');
  });

  it('keeps Vale unavailable when a completed run omits observations', () => {
    const original = base();
    const { observations: _observations, ...vale } = original.vale;
    const result = composeDocSmithFileBaseline({ ...original, vale });

    expect(result.vale.status).toBe('unavailable');
    expect(result.vale.evidence.evidenceLevel).toBeNull();
  });

  it('shows per-file failure when one tool fails independently', () => {
    const original = base();
    const input: DocSmithBaselineInput = {
      ...original,
      markdownlint: {
        ...original.markdownlint,
        execution: 'failed',
        files: [
          { path: 'docs/a.md', status: 'failed' },
          { path: 'docs/b.md', status: 'failed' },
        ],
      },
    };
    const result = composeDocSmithFileBaseline(input);
    expect(result.markdownlint.status).toBe('failed');
    expect(result.markdownlint.evidence).not.toHaveProperty('evidenceLevel');
    expect(result.vale.status).toBe('findings');
    expect(result.files[0]).toMatchObject({ markdownlint: 'failed', vale: 'reviewed' });
  });

  it('keeps missing inventory unavailable and rejects mismatched file or diagnostic paths', () => {
    const original = base();
    const { inventory: _inventory, ...withoutInventory } = original;
    const { files: _markdownFiles, ...markdownWithoutFiles } = original.markdownlint;
    const { files: _valeFiles, ...valeWithoutFiles } = original.vale;
    const noInventory: DocSmithBaselineInput = {
      ...withoutInventory,
      markdownlint: markdownWithoutFiles,
      vale: valeWithoutFiles,
    };
    const unavailable = composeDocSmithFileBaseline(noInventory);
    expect(unavailable.inventory).toBe('unavailable');
    expect(unavailable.markdownlint.status).toBe('unavailable');
    expect(unavailable.vale.status).toBe('unavailable');
    expect(unavailable.files).toEqual([]);

    const mismatchedInventory = {
      ...base(),
      vale: { ...base().vale, files: [{ path: 'docs/elsewhere.md', status: 'reviewed' as const }] },
    };
    expect(() => composeDocSmithFileBaseline(mismatchedInventory)).toThrow();
    const mismatchedDiagnostic = {
      ...base(),
      markdownlint: {
        ...base().markdownlint,
        diagnostics: [{ path: 'docs/elsewhere.md', ruleId: 'MD001', startLine: 1 }],
      },
    };
    expect(() => composeDocSmithFileBaseline(mismatchedDiagnostic)).toThrow();
  });
});
