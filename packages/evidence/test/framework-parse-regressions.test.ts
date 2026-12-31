import { describe, expect, it } from 'vitest';
import { findFrameworkParseRegressions } from '../src/framework-parse-regressions.js';
import { projectFrameworkLintEvidence } from '../src/framework-lint-evidence.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };
const changed = [{ path: 'src/a.tsx', lines: [{ start: 1, end: 10 }] }];
const message = (line: number) => ({
  ruleId: null,
  line,
  severity: 2,
  fatal: true,
  message: 'Parsing error',
});
const reportAt = (filePath: string, ...lines: number[]) => [
  {
    filePath,
    messages: lines.map(message),
    errorCount: lines.length,
    warningCount: 0,
    fatalErrorCount: lines.length,
  },
];
const report = (...lines: number[]) => reportAt('src/a.tsx', ...lines);
const evidence = (value: unknown) =>
  projectFrameworkLintEvidence(Buffer.from(JSON.stringify(value)), provenance, changed, {
    origin: 'executed',
    ruleIds: ['react/hooks'],
  });
const run = (value: {
  report: unknown;
  config?: string;
  files?: Array<{ path: string; status: 'completed' | 'skipped' | 'not_measured' }>;
  complete?: boolean;
}) => ({
  evidence: evidence(value.report),
  configuration: value.config ?? 'frontend-v1',
  completion: {
    inventoryComplete: value.complete ?? true,
    files: value.files ?? [{ path: 'src/a.tsx', status: 'completed' as const }],
  },
});

describe('framework parse regressions', () => {
  it('classifies multiple parse errors per file and keeps bounded locations without messages', () => {
    const result = findFrameworkParseRegressions({
      base: run({ report: report() }),
      head: run({ report: report(3, 8) }),
    });
    expect(result.newFailures).toEqual([
      {
        path: 'src/a.tsx',
        classification: 'new',
        parseErrorCount: 2,
        locations: [
          { line: 3, endLine: 3 },
          { line: 8, endLine: 8 },
        ],
        locationsTruncated: false,
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('Parsing error');
  });

  it('accepts an explicitly completed clean report and separates persistent and recovered failures', () => {
    const persistent = findFrameworkParseRegressions({
      base: run({ report: report(2) }),
      head: run({ report: report(4) }),
    });
    expect(persistent.persistentFailures[0]?.parseErrorCount).toBe(1);
    const recovered = findFrameworkParseRegressions({
      base: run({ report: report(2) }),
      head: run({ report: report() }),
    });
    expect(recovered.recoveredFailures).toEqual([
      {
        path: 'src/a.tsx',
        classification: 'recovered',
        parseErrorCount: 0,
        locations: [],
        locationsTruncated: false,
      },
    ]);
  });

  it('does not compare mismatched configurations and preserves each evidence origin', () => {
    const result = findFrameworkParseRegressions({
      base: run({ report: report(), config: 'base-config' }),
      head: run({ report: report(5), config: 'head-config' }),
    });
    expect(result.comparable).toBe(false);
    expect(result.indeterminateFailures[0]?.classification).toBe('indeterminate');
    expect(result.origin).toEqual({ base: 'executed', head: 'executed' });
  });

  it('uses caller correspondence for renamed files', () => {
    const base = run({
      report: [
        {
          filePath: 'src/old.tsx',
          messages: [message(2)],
          errorCount: 1,
          warningCount: 0,
          fatalErrorCount: 1,
        },
      ],
      files: [{ path: 'src/old.tsx', status: 'completed' }],
    });
    const head = run({
      report: [
        {
          filePath: 'src/new.tsx',
          messages: [message(4)],
          errorCount: 1,
          warningCount: 0,
          fatalErrorCount: 1,
        },
      ],
      files: [{ path: 'src/new.tsx', status: 'completed' }],
    });
    const result = findFrameworkParseRegressions({
      base,
      head,
      correspondence: [{ basePath: 'src/old.tsx', headPath: 'src/new.tsx' }],
    });
    expect(result.persistentFailures[0]?.path).toBe('src/new.tsx');
  });

  it('treats a recreated rename source as a new file', () => {
    const base = run({
      report: report(2),
      files: [{ path: 'src/a.tsx', status: 'completed' }],
    });
    const head = run({
      report: report(2),
      files: [
        { path: 'src/a.tsx', status: 'completed' },
        { path: 'src/b.tsx', status: 'completed' },
      ],
    });
    const result = findFrameworkParseRegressions({
      base,
      head,
      correspondence: [{ basePath: 'src/a.tsx', headPath: 'src/b.tsx' }],
    });

    expect(result.newFailures.map(({ path }) => path)).toEqual(['src/a.tsx']);
    expect(result.persistentFailures).toEqual([]);
  });

  it('does not treat a renamed target as the same-path recovery of an unrelated base file', () => {
    for (const recreatedSourceHasErrors of [false, true]) {
      const base = run({
        report: [
          ...(recreatedSourceHasErrors ? reportAt('src/a.tsx', 1) : []),
          ...reportAt('src/b.tsx', 2),
        ],
        files: [
          { path: 'src/a.tsx', status: 'completed' },
          { path: 'src/b.tsx', status: 'completed' },
        ],
      });
      const head = run({
        report: [],
        files: [{ path: 'src/b.tsx', status: 'completed' }],
      });

      const result = findFrameworkParseRegressions({
        base,
        head,
        correspondence: [{ basePath: 'src/a.tsx', headPath: 'src/b.tsx' }],
      });

      expect(result.recoveredFailures.map(({ path }) => path)).toEqual(
        recreatedSourceHasErrors ? ['src/b.tsx'] : [],
      );
    }
  });

  it('reports skipped and unmeasured files separately and keeps partial inventories indeterminate', () => {
    const head = run({
      report: [],
      complete: false,
      files: [
        { path: 'src/skipped.tsx', status: 'skipped' },
        { path: 'src/unknown.tsx', status: 'not_measured' },
      ],
    });
    const result = findFrameworkParseRegressions({
      base: run({ report: [], complete: false, files: [] }),
      head,
    });
    expect(result.skipped).toEqual({ base: [], head: ['src/skipped.tsx'] });
    expect(result.neverMeasured).toEqual({ base: [], head: ['src/unknown.tsx'] });
    expect(result.newFailures).toEqual([]);
    expect(result.inventoryComplete).toEqual({ base: false, head: false });
  });
});
