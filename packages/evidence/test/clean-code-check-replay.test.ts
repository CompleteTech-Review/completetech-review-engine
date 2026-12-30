import { describe, expect, it } from 'vitest';
import {
  replayCleanCodeCi,
  type CleanCodeReplayResult,
  type CleanCodeReplayRun,
} from '../src/clean-code-check-replay.js';
import type { CleanCodeCiReport } from '../src/clean-code-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const app = { appId: 3 };
const tool = { toolName: 'clippy', toolVersion: '1', tier: 1 as const };
const sarif = (message: string) =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name: 'clippy', version: '1' } },
          results: [
            {
              ruleId: 'example',
              level: 'warning',
              message: { text: message },
              locations: [
                {
                  physicalLocation: {
                    artifactLocation: { uri: 'src/a.rs' },
                    region: { startLine: 1 },
                  },
                },
              ],
            },
          ],
        },
      ],
    }),
  );
const upload: CleanCodeCiReport = { ...scope, provenance: tool, content: sarif('same') };
const run = (checkRunId: number, message = 'same'): CleanCodeReplayRun => ({
  ...scope,
  application: app,
  toolProvenance: tool,
  annotations: [{ path: 'src/a.rs', start_line: 1, message, annotation_level: 'warning' }],
  checkRunId,
});
const complete = (result: CleanCodeReplayResult) => {
  if (result.status === 'incomplete') throw new Error('expected a complete replay');
  return result;
};

describe('CleanCode combined CI replay', () => {
  it('leaves overlap unresolved unless a trusted upload proves the run unrelated', () => {
    const result = complete(
      replayCleanCodeCi({ scope, complete: true, reports: [upload], runs: [run(4)] }),
    );
    expect(result.status).toBe('available');
    expect(result.annotations[0]).toMatchObject({ countable: [], unresolved: [0] });
  });

  it('counts distinct observations and preserves both index sets', () => {
    const result = complete(
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [{ ...upload, unrelatedCheckRuns: [{ appId: 3, checkRunId: 4 }] }],
        runs: [run(4, 'distinct')],
      }),
    );
    expect(result.annotations[0]).toMatchObject({ countable: [0], unresolved: [] });
  });

  it('does not infer non-overlap from near-matching SARIF and annotation text', () => {
    const punctuatedUpload: CleanCodeCiReport = {
      ...upload,
      content: sarif('unused variable: `x`'),
    };
    const result = complete(
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [punctuatedUpload],
        runs: [run(4, 'unused variable: x')],
      }),
    );
    expect(result.annotations[0]).toMatchObject({ countable: [], unresolved: [0] });
  });

  it('keeps identical observations from separate runs unresolved independent of input order', () => {
    const first = complete(
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [],
        runs: [run(4), run(5)],
      }),
    );
    const second = complete(
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [],
        runs: [run(5), run(4)],
      }),
    );
    const byRun = (value: typeof first) =>
      value.annotations
        .map((entry) => [entry.checkRun.checkRunId, entry.countable, entry.unresolved])
        .sort(([a], [b]) => Number(a) - Number(b));
    expect(byRun(first)).toEqual(byRun(second));
    expect(first.annotations.every((entry) => entry.unresolved[0] === 0)).toBe(true);
  });

  it('separates empty complete inventory, incomplete discovery, and a clean available report', () => {
    expect(replayCleanCodeCi({ scope, complete: true, reports: [], runs: [] }).status).toBe(
      'empty',
    );
    expect(replayCleanCodeCi({ scope, complete: false, reports: [], runs: [] }).status).toBe(
      'incomplete',
    );
    const clean: CleanCodeCiReport = {
      ...upload,
      content: Buffer.from(
        JSON.stringify({
          version: '2.1.0',
          runs: [{ tool: { driver: { name: 'clippy', version: '1' } }, results: [] }],
        }),
      ),
    };
    expect(replayCleanCodeCi({ scope, complete: true, reports: [clean], runs: [] }).status).toBe(
      'available',
    );
  });

  it('rejects uncertain application or tool provenance and stale or foreign scopes', () => {
    expect(() =>
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [],
        runs: [{ ...run(4), application: { appId: 0 } }],
      }),
    ).toThrow();
    expect(() =>
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [],
        runs: [{ ...run(4), toolProvenance: { ...tool, tier: 2 } }],
      }),
    ).toThrow();
    expect(() =>
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [],
        runs: [{ ...run(4), headSha: 'b'.repeat(40) }],
      }),
    ).toThrow();
    expect(() =>
      replayCleanCodeCi({
        scope,
        complete: true,
        reports: [{ ...upload, repositoryId: 99 }],
        runs: [],
      }),
    ).toThrow();
  });
});
