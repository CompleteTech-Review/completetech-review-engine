import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '@ctr/evidence';
import {
  replayAccessFirstPlaywrightJunit,
  type AccessFirstPlaywrightJunitReport,
} from '../src/accessfirst-junit-replay.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  ...scope,
  id: 'keyboard-finding',
  rule: 'keyboard/no-trap',
  target: 'src/dialog.tsx:dialog',
  findingType: 'keyboard' as const,
  evidenceLevel: 'model_inferred' as const,
  evidence: { source: 'model' as const, tier: 0 as const },
};
const normalized = (xml: string, tool = 'playwright-keyboard-focus', tier = 1 as const) =>
  normalizeJunit(Buffer.from(xml), { toolName: tool, toolVersion: '1.0', tier }, []);
const report = (
  id: string,
  report = normalized('<testsuite><testcase name="case"><failure/></testcase></testsuite>'),
  overrides: Partial<AccessFirstPlaywrightJunitReport> = {},
): AccessFirstPlaywrightJunitReport => ({ id, scope, report, ...overrides });
const link = (reportId: string, caseIndex: number, overrides = {}) => ({
  reportId,
  caseIndex,
  findingId: finding.id,
  rule: finding.rule,
  target: finding.target,
  verified: true as const,
  ...overrides,
});

describe('AccessFirst normalized Playwright JUnit replay', () => {
  it('binds original indexes across suites, including skipped cases and repeated names', () => {
    const inventory = normalized(
      '<testsuites><testsuite name="one"><testcase name="same"><skipped/></testcase></testsuite><testsuite name="two"><testcase name="same"><failure/></testcase></testsuite></testsuites>',
    );
    const result = replayAccessFirstPlaywrightJunit({
      scope,
      complete: true,
      findings: [finding],
      reports: [report('pw', inventory)],
      links: [link('pw', 1)],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.findings[0]?.card).toBe('Matching CI evidence was provided for this finding.');
    expect(result.findings[0]?.summary).toBe(result.findings[0]?.card);
  });

  it('never counts an infrastructure error as a keyboard failure', () => {
    const inventory = normalized(
      '<testsuite><testcase name="error"><error/></testcase></testsuite>',
    );
    const result = replayAccessFirstPlaywrightJunit({
      scope,
      complete: true,
      findings: [finding],
      reports: [report('pw', inventory)],
      links: [link('pw', 0)],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.errors).toEqual([{ reportId: 'pw', caseIndex: 0 }]);
  });

  it('rejects wrong tools, stale report scopes, and duplicate associations', () => {
    expect(() =>
      replayAccessFirstPlaywrightJunit({
        scope,
        complete: true,
        findings: [finding],
        reports: [report('pw', normalized('<testsuite><testcase name="x"/></testsuite>', 'pa11y'))],
        links: [],
      }),
    ).toThrow(/report/u);
    expect(() =>
      replayAccessFirstPlaywrightJunit({
        scope,
        complete: true,
        findings: [finding],
        reports: [report('pw', undefined, { scope: { ...scope, headSha: 'b'.repeat(40) } })],
        links: [],
      }),
    ).toThrow(/scope/u);
    expect(() =>
      replayAccessFirstPlaywrightJunit({
        scope,
        complete: true,
        findings: [finding],
        reports: [report('pw')],
        links: [link('pw', 0), link('pw', 0)],
      }),
    ).toThrow(/association/u);
  });

  it('requires verified exact rule and target associations and honors finding semantics', () => {
    const base = { scope, complete: true, findings: [finding], reports: [report('pw')] };
    const wrongTarget = replayAccessFirstPlaywrightJunit({
      ...base,
      links: [link('pw', 0, { target: 'src/other.tsx:dialog' })],
    });
    expect(wrongTarget.findings[0]?.evidenceLevel).toBe('model_inferred');
    const wrongRule = replayAccessFirstPlaywrightJunit({
      ...base,
      links: [link('pw', 0, { rule: 'keyboard/other' })],
    });
    expect(wrongRule.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(() =>
      replayAccessFirstPlaywrightJunit({
        ...base,
        links: [link('pw', 0, { verified: false }) as never],
      }),
    ).toThrow(/association/u);
    const semantic = replayAccessFirstPlaywrightJunit({
      ...base,
      findings: [{ ...finding, findingType: 'semantics' as const }],
      links: [link('pw', 0)],
    });
    expect(semantic.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('reports complete empty inventories in card and summary', () => {
    const result = replayAccessFirstPlaywrightJunit({
      scope,
      complete: true,
      findings: [finding],
      reports: [],
      links: [],
    });
    expect(result.findings[0]?.card).toContain('No Playwright CI evidence');
    expect(result.findings[0]?.summary).toContain('No Playwright CI evidence');
  });

  it('marks an empty incomplete inventory as unknown in card and summary', () => {
    const result = replayAccessFirstPlaywrightJunit({
      scope,
      complete: false,
      findings: [finding],
      reports: [],
      links: [],
    });
    expect(result.findings[0]?.card).toBe('Playwright CI evidence availability is unknown.');
    expect(result.findings[0]?.summary).toBe('Playwright CI evidence availability is unknown.');
  });

  it('requires an explicit boolean completeness flag', () => {
    expect(() =>
      replayAccessFirstPlaywrightJunit({
        scope,
        complete: undefined as never,
        findings: [finding],
        reports: [],
        links: [],
      }),
    ).toThrow(/input/u);
  });

  it('omits raw failure messages from card and summary', () => {
    const inventory = normalized(
      '<testsuite><testcase name="x"><failure message="private runner text"/></testcase></testsuite>',
    );
    const result = replayAccessFirstPlaywrightJunit({
      scope,
      complete: true,
      findings: [finding],
      reports: [report('pw', inventory)],
      links: [link('pw', 0)],
    });
    expect(result.findings[0]?.card).not.toContain('private runner text');
    expect(result.findings[0]?.summary).not.toContain('private runner text');
  });
});
