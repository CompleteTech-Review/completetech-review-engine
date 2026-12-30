import { describe, expect, it } from 'vitest';
import { correlateJscpdReportPairs } from '../src/jscpd-report-pairs.js';

const provenance = { toolName: 'jscpd', toolVersion: '1.0', tier: 0 as const };
const root = '/workspace/project';
const report = (duplicates: unknown) => ({ duplicates });
const entry = (
  firstName: string,
  firstStart: number,
  firstEnd: number,
  secondName: string,
  secondStart: number,
  secondEnd: number,
) => ({
  firstFile: { name: firstName, start: firstStart, end: firstEnd },
  secondFile: { name: secondName, start: secondStart, end: secondEnd },
  fragment: 'omit me',
});

describe('jscpd report pair adapter', () => {
  it('projects same-file pairs and marks a change on the final second-side line', () => {
    const result = correlateJscpdReportPairs(
      report([entry('/workspace/project/src/a.ts', 2, 5, './src/a.ts', 12, 15)]),
      root,
      [{ path: 'src/a.ts', lines: [{ start: 15, end: 15 }] }],
      provenance,
      'executed',
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-block',
        first: { path: 'src/a.ts', start: 2, end: 5, overlapsChangedLines: false },
        second: { path: 'src/a.ts', start: 12, end: 15, overlapsChangedLines: true },
      },
    ]);
  });

  it('collapses reversed duplicate rows and keeps non-executed provenance model-inferred', () => {
    const forward = entry('/workspace/project/a.ts', 1, 3, '/workspace/project/b.ts', 8, 9);
    const reverse = entry('/workspace/project/b.ts', 8, 9, '/workspace/project/a.ts', 1, 3);
    expect(
      correlateJscpdReportPairs(
        report([forward, reverse]),
        root,
        [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }],
        provenance,
        'caller_claimed',
      ),
    ).toMatchObject({
      source: 'model',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          first: { path: 'a.ts', overlapsChangedLines: true },
          second: { path: 'b.ts', overlapsChangedLines: false },
        },
      ],
    });
  });

  it('rejects a malformed later row and paths outside the trusted root', () => {
    expect(() =>
      correlateJscpdReportPairs(
        report([entry('/workspace/project/a.ts', 1, 2, '/workspace/project/b.ts', 3, 4), {}]),
        root,
        [],
        provenance,
        'executed',
      ),
    ).toThrow('Evidence normalization invalid_input');
    expect(() =>
      correlateJscpdReportPairs(
        report([entry('/workspace/project-evil/a.ts', 1, 2, '/workspace/project/b.ts', 3, 4)]),
        root,
        [],
        provenance,
        'executed',
      ),
    ).toThrow('Evidence normalization invalid_input');
  });

  it('rejects sparse or oversized duplicate lists before projection', () => {
    const sparse = new Array(2);
    sparse[1] = entry('/workspace/project/a.ts', 1, 2, '/workspace/project/b.ts', 3, 4);
    expect(() =>
      correlateJscpdReportPairs(report(sparse), root, [], provenance, 'executed'),
    ).toThrow('Evidence normalization invalid_input');
    expect(() =>
      correlateJscpdReportPairs(report(new Array(2001)), root, [], provenance, 'executed'),
    ).toThrow('Evidence normalization size_limit');
  });
});
