import { describe, expect, it } from 'vitest';
import {
  projectArchGuardCiFindings,
  type ArchGuardFinding,
  type ArchGuardRuleAssociation,
} from '../src/archguard-ci-findings.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const HEAD_SHA = 'a'.repeat(40);
const STALE_SHA = 'b'.repeat(40);
const scope = { installationId: 1, repositoryId: 2, headSha: HEAD_SHA };
const evidenceCeilings = {
  'dependency-violation': 'test_reproduced',
  'unnecessary-coupling': 'static_tool',
  'refactoring-recommendation': 'model_inferred',
} as const;

function junitReport(xml: string, tier: 0 | 1 | 2 = 1) {
  return normalizeJunit(Buffer.from(xml), { toolName: 'archunit', toolVersion: '1.3.0', tier }, []);
}

function finding(
  id: string,
  evidenceLevel: ArchGuardFinding['evidenceLevel'] = 'static_tool',
  headSha = HEAD_SHA,
  type: keyof typeof evidenceCeilings = 'dependency-violation',
): ArchGuardFinding {
  return { id, headSha, evidenceLevel, architecture: { type } };
}

describe('projectArchGuardCiFindings', () => {
  it('promotes only the uniquely associated finding matching a failing class and method', () => {
    const evidence = junitReport(
      `<testsuite name="archunit">
        <testcase classname="com.example.arch.LayerTest" name="noCycles"><failure message="cycle found"/></testcase>
        <testcase classname="com.example.arch.DomainTest" name="noCycles"/>
      </testsuite>`,
    );

    const result = projectArchGuardCiFindings({
      scope,
      evidenceCeilings,
      complete: true,
      reports: [{ ...scope, evidence }],
      findings: [finding('f-layer', 'model_inferred'), finding('f-domain', 'static_tool')],
      associations: [
        {
          findingId: 'f-layer',
          rule: { classname: 'com.example.arch.LayerTest', name: 'noCycles' },
        },
        {
          findingId: 'f-domain',
          rule: { classname: 'com.example.arch.DomainTest', name: 'noCycles' },
        },
      ],
    });

    expect(result.availability).toBe('available');
    expect(result.card).toMatch(/available/i);
    expect(result.summary).toMatch(/available/i);
    expect(result.findings).toEqual([
      {
        finding: finding('f-layer', 'test_reproduced'),
        correlation: 'matched',
        promoted: true,
      },
      {
        finding: finding('f-domain', 'static_tool'),
        correlation: 'unmatched',
        promoted: false,
      },
    ]);
  });

  it('supports Tier 2 reports and preserves stronger or equal evidence levels', () => {
    const evidence = junitReport(
      `<testsuite><testcase classname="com.example.ArchTest" name="layers"><failure/></testcase></testsuite>`,
      2,
    );
    const rule = { classname: 'com.example.ArchTest', name: 'layers' };

    const result = projectArchGuardCiFindings({
      scope,
      evidenceCeilings,
      complete: true,
      reports: [{ ...scope, evidence }],
      findings: [
        finding('f-runtime', 'runtime_verified'),
        finding('f-reproduced', 'test_reproduced'),
      ],
      associations: [
        { findingId: 'f-runtime', rule },
        { findingId: 'f-reproduced', rule },
      ],
    });

    expect(result.findings).toEqual([
      {
        finding: finding('f-runtime', 'runtime_verified'),
        correlation: 'matched',
        promoted: false,
      },
      {
        finding: finding('f-reproduced', 'test_reproduced'),
        correlation: 'matched',
        promoted: false,
      },
    ]);
  });

  it('keeps matched findings at their architecture type evidence ceilings', () => {
    const evidence = junitReport(
      `<testsuite>
        <testcase classname="com.example.RefactorTest" name="layers"><failure/></testcase>
        <testcase classname="com.example.CouplingTest" name="coupling"><failure/></testcase>
      </testsuite>`,
    );
    const result = projectArchGuardCiFindings({
      scope,
      evidenceCeilings,
      complete: true,
      reports: [{ ...scope, evidence }],
      findings: [
        finding('f-refactor', 'model_inferred', HEAD_SHA, 'refactoring-recommendation'),
        finding('f-coupling', 'static_tool', HEAD_SHA, 'unnecessary-coupling'),
      ],
      associations: [
        {
          findingId: 'f-refactor',
          rule: { classname: 'com.example.RefactorTest', name: 'layers' },
        },
        {
          findingId: 'f-coupling',
          rule: { classname: 'com.example.CouplingTest', name: 'coupling' },
        },
      ],
    });

    expect(result.findings).toEqual([
      {
        finding: finding('f-refactor', 'model_inferred', HEAD_SHA, 'refactoring-recommendation'),
        correlation: 'matched',
        promoted: false,
      },
      {
        finding: finding('f-coupling', 'static_tool', HEAD_SHA, 'unnecessary-coupling'),
        correlation: 'matched',
        promoted: false,
      },
    ]);
  });

  it('does not let a matching name inside a finding create a trusted association', () => {
    const evidence = junitReport(
      `<testsuite><testcase classname="com.example.ArchTest" name="layers"><failure/></testcase></testsuite>`,
    );
    const spoofed = {
      ...finding('f-spoofed', 'static_tool'),
      classname: 'com.example.ArchTest',
      name: 'layers',
      ruleName: 'layers',
      rule: { classname: 'com.example.ArchTest', name: 'layers' },
    };

    const result = projectArchGuardCiFindings({
      scope,
      evidenceCeilings,
      complete: true,
      reports: [{ ...scope, evidence }],
      findings: [spoofed],
      associations: [],
    });

    expect(result.availability).toBe('available');
    expect(result.findings).toEqual([
      {
        finding: spoofed,
        correlation: 'missing_association',
        promoted: false,
      },
    ]);
    expect(result.findings[0]?.finding.evidenceLevel).toBe('static_tool');
  });

  it('leaves findings with missing or conflicting associations unchanged', () => {
    const evidence = junitReport(
      `<testsuite>
        <testcase classname="com.example.LayerTest" name="noCycles"><failure/></testcase>
        <testcase classname="com.example.DomainTest" name="noCycles"/>
      </testsuite>`,
    );
    const associations: ArchGuardRuleAssociation[] = [
      {
        findingId: 'f-conflict',
        rule: { classname: 'com.example.LayerTest', name: 'noCycles' },
      },
      {
        findingId: 'f-conflict',
        rule: { classname: 'com.example.DomainTest', name: 'noCycles' },
      },
      {
        findingId: 'f-dup',
        rule: { classname: 'com.example.LayerTest', name: 'noCycles' },
      },
      {
        findingId: 'f-dup',
        rule: { classname: 'com.example.LayerTest', name: 'noCycles' },
      },
    ];

    const result = projectArchGuardCiFindings({
      scope,
      evidenceCeilings,
      complete: true,
      reports: [{ ...scope, evidence }],
      findings: [
        finding('f-missing', 'model_inferred'),
        finding('f-conflict', 'static_tool'),
        finding('f-dup', 'static_tool'),
      ],
      associations,
    });

    expect(
      result.findings.map((entry) => [
        entry.finding.id,
        entry.finding.evidenceLevel,
        entry.correlation,
        entry.promoted,
      ]),
    ).toEqual([
      ['f-missing', 'model_inferred', 'missing_association', false],
      ['f-conflict', 'static_tool', 'conflicting_association', false],
      ['f-dup', 'static_tool', 'conflicting_association', false],
    ]);
  });

  it('reports unknown availability without promoting on incomplete collection', () => {
    const evidence = junitReport(
      `<testsuite><testcase classname="com.example.ArchTest" name="layers"><failure/></testcase></testsuite>`,
    );

    const result = projectArchGuardCiFindings({
      scope,
      evidenceCeilings,
      complete: false,
      reports: [{ ...scope, evidence }],
      findings: [finding('f-1', 'static_tool')],
      associations: [
        { findingId: 'f-1', rule: { classname: 'com.example.ArchTest', name: 'layers' } },
      ],
    });

    expect(result.availability).toBe('unknown');
    expect(result.card).toMatch(/unknown/i);
    expect(result.summary).toMatch(/unknown/i);
    expect(result.findings).toEqual([
      { finding: finding('f-1', 'static_tool'), correlation: 'unknown', promoted: false },
    ]);
  });

  it('reports complete absence on both card and summary when no reports exist', () => {
    const result = projectArchGuardCiFindings({
      scope,
      evidenceCeilings,
      complete: true,
      reports: [],
      findings: [finding('f-1', 'model_inferred')],
      associations: [
        { findingId: 'f-1', rule: { classname: 'com.example.ArchTest', name: 'layers' } },
      ],
    });

    expect(result.availability).toBe('absent');
    expect(result.card).toMatch(/no .*ci evidence/i);
    expect(result.summary).toMatch(/no .*ci evidence/i);
    expect(result.findings).toEqual([
      { finding: finding('f-1', 'model_inferred'), correlation: 'absent', promoted: false },
    ]);
  });

  it('rejects stale report scope and mismatched finding head SHA', () => {
    const evidence = junitReport(
      `<testsuite><testcase classname="com.example.ArchTest" name="layers"><failure/></testcase></testsuite>`,
    );

    for (const staleScope of [
      { ...scope, headSha: STALE_SHA },
      { ...scope, installationId: 99 },
      { ...scope, repositoryId: 99 },
    ]) {
      expect(() =>
        projectArchGuardCiFindings({
          scope,
          evidenceCeilings,
          complete: true,
          reports: [{ ...staleScope, evidence }],
          findings: [finding('f-1')],
          associations: [],
        }),
      ).toThrow(NormalizationError);
    }

    expect(() =>
      projectArchGuardCiFindings({
        scope,
        evidenceCeilings,
        complete: false,
        reports: [{ ...scope, headSha: STALE_SHA, evidence }],
        findings: [],
        associations: [],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      projectArchGuardCiFindings({
        scope,
        evidenceCeilings,
        complete: true,
        reports: [{ ...scope, evidence }],
        findings: [finding('f-stale', 'static_tool', STALE_SHA)],
        associations: [],
      }),
    ).toThrow(NormalizationError);
  });

  it('rejects duplicate findings, dangling associations, Tier 0 reports, and oversized lists', () => {
    const evidence = junitReport(
      `<testsuite><testcase classname="com.example.ArchTest" name="layers"><failure/></testcase></testsuite>`,
    );

    expect(() =>
      projectArchGuardCiFindings({
        scope,
        evidenceCeilings,
        complete: true,
        reports: [{ ...scope, evidence }],
        findings: [finding('f-1'), finding('f-1')],
        associations: [],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      projectArchGuardCiFindings({
        scope,
        evidenceCeilings,
        complete: true,
        reports: [{ ...scope, evidence }],
        findings: [finding('f-1')],
        associations: [
          { findingId: 'f-unknown', rule: { classname: 'com.example.ArchTest', name: 'layers' } },
        ],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      projectArchGuardCiFindings({
        scope,
        evidenceCeilings,
        complete: true,
        reports: [{ ...scope, evidence: junitReport('<testsuite/>', 0) }],
        findings: [],
        associations: [],
      }),
    ).toThrow(NormalizationError);

    expect(() =>
      projectArchGuardCiFindings({
        scope,
        evidenceCeilings,
        complete: true,
        reports: [],
        findings: Array.from({ length: 2001 }, (_, idx) => finding(`f-${idx}`)),
        associations: [],
      }),
    ).toThrow(NormalizationError);
  });
});
