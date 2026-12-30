import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '@ctr/evidence';
import { replayApiShieldJunit, type ApiShieldJunitReport } from '../src/apishield-junit-replay.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const findings = [
  { id: 'finding-failed', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
  { id: 'finding-stale', headSha: 'b'.repeat(40), evidenceLevel: 'static_tool' as const },
];
const makeReport = (xml: string, tool: 'schemathesis' | 'pact' | 'newman' = 'schemathesis') =>
  normalizeJunit(Buffer.from(xml), { toolName: tool, toolVersion: '1.0', tier: 1 }, []);
const report = (
  id: string,
  normalized = makeReport('<testsuite><testcase name="case"><failure/></testcase></testsuite>'),
  overrides: Partial<ApiShieldJunitReport> = {},
): ApiShieldJunitReport => ({
  id,
  scope,
  tool: normalized.tool.name as ApiShieldJunitReport['tool'],
  report: normalized,
  ...overrides,
});
const link = (reportId: string, caseIndex: number, findingId = 'finding-failed') => ({
  reportId,
  caseIndex,
  findingId,
});

describe('APIShield normalized JUnit replay', () => {
  it('promotes attributed failed cases from all supported tools within independent report scope', () => {
    const reports = (['schemathesis', 'pact', 'newman'] as const).map((tool, index) =>
      report(
        `report-${index}`,
        makeReport('<testsuite><testcase name="case"><failure/></testcase></testsuite>', tool),
        {
          scope: { ...scope },
        },
      ),
    );
    const result = replayApiShieldJunit({
      scope,
      findings: [findings[0]!],
      reports,
      links: reports.map(({ id }) => link(id, 0)),
    });
    expect(result.evaluation.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('requires finding head, report scope, report identity and explicit unique case attribution', () => {
    expect(() =>
      replayApiShieldJunit({
        scope,
        findings,
        reports: [report('r')],
        links: [link('r', 0, 'finding-stale')],
      }),
    ).toThrow(/finding head/u);
    expect(() =>
      replayApiShieldJunit({
        scope,
        findings: [findings[0]!],
        reports: [report('r', undefined, { scope: { ...scope, headSha: 'b'.repeat(40) } })],
        links: [],
      }),
    ).toThrow(/report scope/u);
    expect(() =>
      replayApiShieldJunit({
        scope,
        findings: [findings[0]!],
        reports: [report('r')],
        links: [link('missing', 0)],
      }),
    ).toThrow();
    expect(() =>
      replayApiShieldJunit({
        scope,
        findings: [findings[0]!],
        reports: [report('r')],
        links: [link('r', 0), link('r', 0)],
      }),
    ).toThrow();
  });

  it('uses case indexes within report identity when names repeat in different suites', () => {
    const normalized = makeReport(
      '<testsuites><testsuite name="one"><testcase name="duplicate"/></testsuite><testsuite name="two"><testcase name="duplicate"><failure/></testcase></testsuite></testsuites>',
    );
    const result = replayApiShieldJunit({
      scope,
      findings: [findings[0]!],
      reports: [report('r', normalized)],
      links: [link('r', 1)],
    });
    expect(result.evaluation.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('accepts maximum-length report IDs and keeps linked evidence distinct', () => {
    const longId = 'r'.repeat(200);
    const normalized = makeReport(
      `<testsuite>${'<testcase name="case"><failure/></testcase>'.repeat(11)}</testsuite>`,
    );
    const result = replayApiShieldJunit({
      scope,
      findings: [findings[0]!],
      reports: [report(longId, normalized), report(`${longId.slice(0, 198)}:0`)],
      links: [link(longId, 0), link(longId, 10), link(`${longId.slice(0, 198)}:0`, 0)],
    });
    expect(result.evaluation.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.unmatched).toHaveLength(9);
  });

  it('keeps pass, skip, error and unmatched cases from raising finding evidence', () => {
    const normalized = makeReport(
      '<testsuite><testcase name="pass"/><testcase name="skip"><skipped/></testcase><testcase name="error"><error/></testcase><testcase name="failed"><failure/></testcase></testsuite>',
    );
    const result = replayApiShieldJunit({
      scope,
      findings: [findings[0]!],
      reports: [report('r', normalized)],
      links: [link('r', 0), link('r', 1), link('r', 2), link('r', 3, 'absent')],
    });
    expect(result.evaluation.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.errors).toEqual([{ reportId: 'r', caseIndex: 2 }]);
    expect(result.unmatched).toEqual([{ reportId: 'r', caseIndex: 3 }]);
  });

  it('handles empty reports and rejects a missing report collection', () => {
    expect(
      replayApiShieldJunit({ scope, findings: [], reports: [], links: [] }).evaluation.summary,
    ).toContain('No CI evidence');
    expect(() =>
      replayApiShieldJunit({ scope, findings: [], reports: undefined as never, links: [] }),
    ).toThrow(/report collection/u);
  });

  it('rejects duplicate report IDs, mismatched tool identity and stale report heads', () => {
    const one = report('r');
    expect(() =>
      replayApiShieldJunit({ scope, findings: [findings[0]!], reports: [one, one], links: [] }),
    ).toThrow();
    expect(() =>
      replayApiShieldJunit({
        scope,
        findings: [findings[0]!],
        reports: [
          report('r', makeReport('<testsuite><testcase name="x"/></testsuite>', 'pact'), {
            tool: 'newman',
          }),
        ],
        links: [],
      }),
    ).toThrow(/report/u);
    expect(() =>
      replayApiShieldJunit({
        scope,
        findings: [findings[0]!],
        reports: [report('r', undefined, { scope: { ...scope, repositoryId: 33 } })],
        links: [],
      }),
    ).toThrow(/report scope/u);
    expect(() =>
      replayApiShieldJunit({
        scope,
        findings: [findings[0]!],
        reports: [report('r', undefined, { scope: { ...scope, installationId: 33 } })],
        links: [],
      }),
    ).toThrow(/report scope/u);
  });

  it('does not expose normalized report messages through evaluator presentation', () => {
    const normalized = makeReport(
      '<testsuite><testcase name="unsafe"><failure message="private runner detail"/></testcase></testsuite>',
    );
    const result = replayApiShieldJunit({
      scope,
      findings: [findings[0]!],
      reports: [report('r', normalized)],
      links: [link('r', 0)],
    });
    expect(JSON.stringify(result)).not.toContain('private runner detail');
  });
});
