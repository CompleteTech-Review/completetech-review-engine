import { describe, expect, it } from 'vitest';
import { importCleanCodeCi, type CleanCodeCiReport } from '../src/clean-code-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const makeReport = (name: string) =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          tool: { driver: { name, version: '1' } },
          results: [
            {
              ruleId: 'example',
              level: 'warning',
              message: { text: 'Example' },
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
const input = (toolName = 'clippy') => ({
  scope,
  reports: [
    {
      ...scope,
      provenance: { toolName, toolVersion: '1', tier: 1 as const },
      content: makeReport(toolName),
    },
  ],
});

describe('CleanCode CI import', () => {
  it.each(['clippy', 'golangci-lint', 'sonarqube-import', 'sonarcloud-import'])(
    'imports %s as static evidence',
    (tool) => {
      const result = importCleanCodeCi(input(tool));
      expect(result.reports[0]).toMatchObject({
        source: 'static_tool',
        evidenceLevel: 'static_tool',
        tier: 1,
        tool: { name: tool },
        results: [{ path: 'src/a.rs' }],
      });
    },
  );
  it('distinguishes a clean report from unavailable evidence', () => {
    const report = input();
    const clean = {
      ...report.reports[0]!,
      content: Buffer.from(
        JSON.stringify({
          version: '2.1.0',
          runs: [{ tool: { driver: { name: 'clippy', version: '1' } }, results: [] }],
        }),
      ),
    };
    expect(importCleanCodeCi({ scope, reports: [clean] }).status).toBe('available');
    expect(importCleanCodeCi({ scope, reports: [] }).status).toBe('unavailable');
  });
  it.each(['clippy', 'golangci-lint', 'sonarqube-import', 'sonarcloud-import'])(
    'rejects undeclared tier 2 for %s',
    (tool) => {
      const report = input(tool);
      expect(() =>
        importCleanCodeCi({
          ...report,
          reports: [
            { ...report.reports[0]!, provenance: { ...report.reports[0]!.provenance, tier: 2 } },
          ],
        }),
      ).toThrow();
    },
  );
  it('rejects sparse report arrays', () => {
    expect(() => importCleanCodeCi({ scope, reports: new Array<CleanCodeCiReport>(1) })).toThrow();
  });
  it.each([{ installationId: 3 }, { repositoryId: 3 }, { headSha: 'b'.repeat(40) }])(
    'rejects mismatched scope %o',
    (difference) => {
      const report = input();
      expect(() =>
        importCleanCodeCi({ ...report, reports: [{ ...report.reports[0]!, ...difference }] }),
      ).toThrow();
    },
  );
  it('rejects invalid tools, tiers, claimed tool identities and malformed reports', () => {
    expect(() => importCleanCodeCi(input('other'))).toThrow();
    const report = input();
    expect(() =>
      importCleanCodeCi({
        ...report,
        reports: [
          { ...report.reports[0]!, provenance: { toolName: 'clippy', toolVersion: '1', tier: 0 } },
        ],
      }),
    ).toThrow();
    expect(() =>
      importCleanCodeCi({
        ...report,
        reports: [{ ...report.reports[0]!, content: makeReport('other') }],
      }),
    ).toThrow();
    expect(() =>
      importCleanCodeCi({
        ...report,
        reports: [{ ...report.reports[0]!, content: Buffer.from('{}') }],
      }),
    ).toThrow();
  });
});
