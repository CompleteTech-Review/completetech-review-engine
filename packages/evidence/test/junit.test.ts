import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import { JUNIT_MAX_BYTES, JUNIT_MAX_DEPTH, normalizeJunit } from '../src/junit.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const provenance: TrustedToolProvenance = { toolName: 'vitest', toolVersion: '5.1.0', tier: 0 };
const fixture = (name: string) =>
  readFileSync(new URL(`../../../fixtures/evidence/${name}`, import.meta.url));
const xml = (value: string) => Buffer.from(value);
const changes: ChangedFile[] = [
  { path: 'src/parser.test.ts', lines: [{ start: 28, end: 32 }] },
  { path: 'src/other.test.ts', lines: [{ start: 1, end: 10 }] },
];
const suite = (body: string) =>
  xml(`<testsuites><testsuite name="s">${body}</testsuite></testsuites>`);

function fails(input: Uint8Array, reason: NormalizationError['reason'], changed = changes): void {
  try {
    normalizeJunit(input, provenance, changed);
    expect.fail('expected normalization failure');
  } catch (error) {
    expect(error).toBeInstanceOf(NormalizationError);
    expect((error as NormalizationError).reason).toBe(reason);
  }
}

describe('JUnit normalization', () => {
  it.each([
    '<!DOCTYPE testsuite>',
    '<!DOCTYPE testsuite PUBLIC "-//Example//DTD Report 1.0//EN" "report.dtd">',
  ])('accepts XML 1.0 with well-formed comments and %s', (doctype) => {
    const report = xml(
      "<?xml version = '1.0'\r\n encoding='UTF-8' standalone='yes'?>\r\n" +
        '<!--report-->' +
        doctype +
        '<testsuite>' +
        '<testcase name="A &amp; B &#x1F331;"/>' +
        '</testsuite><!--end-->',
    );
    const result = normalizeJunit(report, provenance, changes);
    expect(result.testCases[0]?.name).toBe('A & B 🌱');
  });

  it('requires explicit file and line attributes for a changed-line match', () => {
    const input = suite(
      '<testcase name="default reporter" classname="src/parser.test.ts"/>' +
        '<testcase name="file attribute enabled" file="src/parser.test.ts"/>',
    );
    expect(normalizeJunit(input, provenance, changes).testCases).toMatchObject([
      { path: null, line: null, change: 'unmapped' },
      { path: 'src/parser.test.ts', line: null, change: 'changed_file' },
    ]);
  });

  it('maps every test case to its file, line, status and changed-line match', () => {
    const result = normalizeJunit(fixture('junit-mixed.xml'), provenance, changes);
    expect(result).toMatchObject({
      format: 'junit-xml',
      source: 'test',
      evidenceLevel: 'test_reproduced',
      tier: 0,
      tool: { name: 'vitest', version: '5.1.0' },
      summary: {
        tests: 5,
        passed: 2,
        failed: 1,
        error: 1,
        skipped: 1,
        failingOnChangedLines: 2,
      },
    });
    expect(result.testCases).toEqual([
      {
        name: 'parses a header',
        classname: 'parser',
        status: 'passed',
        path: 'src/parser.test.ts',
        line: 12,
        message: null,
        change: 'changed_file',
      },
      {
        name: 'rejects <bad> input',
        classname: 'parser',
        status: 'failed',
        path: 'src/parser.test.ts',
        line: 30,
        message: 'expected 2 & got 3',
        change: 'changed_line',
      },
      {
        name: 'handles unicode',
        classname: 'parser',
        status: 'skipped',
        path: 'src/parser.test.ts',
        line: 44,
        message: 'pending fixture',
        change: 'changed_file',
      },
      {
        name: 'throws',
        classname: null,
        status: 'error',
        path: 'src/other.test.ts',
        line: 7,
        message: 'TypeError: boom',
        change: 'changed_line',
      },
      {
        name: 'no location',
        classname: 'legacy.Suite',
        status: 'passed',
        path: null,
        line: null,
        message: null,
        change: 'unmapped',
      },
    ]);
    expect(Object.isFrozen(result.testCases[0])).toBe(true);
  });

  it('uses the failure body when no message attribute exists, and a single testsuite root', () => {
    const result = normalizeJunit(
      xml(
        '<testsuite name="s" file="src/a.ts"><testcase name="t"><failure>\n boom \n</failure></testcase></testsuite>',
      ),
      provenance,
      [{ path: 'src/b.ts', lines: [{ start: 1, end: 1 }] }],
    );
    expect(result.testCases[0]).toMatchObject({
      status: 'failed',
      message: 'boom',
      path: 'src/a.ts',
      change: 'unchanged_file',
    });
  });

  it('strips only the trusted checkout root from absolute file attributes', () => {
    const input = suite('<testcase name="t" file="/work/repo/src/other.test.ts" line="3"/>');
    const result = normalizeJunit(input, provenance, changes, { repositoryRoot: '/work/repo' });
    expect(result.testCases[0]).toMatchObject({
      path: 'src/other.test.ts',
      change: 'changed_line',
    });
    fails(input, 'invalid_junit');
    expect(() =>
      normalizeJunit(input, provenance, changes, { repositoryRoot: 'work/repo' }),
    ).toThrow(NormalizationError);
  });

  it.each(['/etc/passwd', '../secret', 'src/../x', 'src//x', 'C:/x', 'src\\x', 'src/./x', './'])(
    'rejects unsafe test file path %s',
    (path) => {
      fails(suite(`<testcase name="t" file="${path}"/>`), 'invalid_junit');
    },
  );

  it.each(['0', '-1', '1.5', '01', 'x', ''])('rejects invalid line %s', (line) => {
    fails(suite(`<testcase name="t" file="src/a.ts" line="${line}"/>`), 'invalid_junit');
  });

  it('rejects test cases without a name and reports without any test case', () => {
    fails(suite('<testcase classname="c"/>'), 'invalid_junit');
    fails(suite('<testcase name="  "/>'), 'invalid_junit');
    fails(suite(''), 'invalid_junit');
  });

  it('rejects a truncated report with a typed reason', () => {
    fails(fixture('junit-truncated.xml'), 'invalid_input');
  });

  it('rejects internal DTD subsets so entity expansion never runs', () => {
    fails(fixture('junit-entity-expansion.xml'), 'invalid_input');
  });

  it.each([
    ['mismatched tags', '<testsuites><testsuite></testsuites>'],
    ['two roots', '<testsuite name="a"/><testsuite name="b"/>'],
    ['unknown entity', '<testsuite><testcase name="&custom;"/></testsuite>'],
    ['bare ampersand', '<testsuite><testcase name="a & b"/></testsuite>'],
    ['duplicate attribute', '<testsuite><testcase name="a" name="b"/></testsuite>'],
    ['unquoted attribute', '<testsuite><testcase name=a/></testsuite>'],
    ['processing instruction', '<testsuite><?php x ?><testcase name="a"/></testsuite>'],
    ['text outside root', 'junk<testsuite><testcase name="a"/></testsuite>'],
    ['non-UTF-8 declaration', '<?xml version="1.0" encoding="ISO-8859-1"?><testsuite/>'],
    ['declaration without version', '<?xml encoding="UTF-8"?><testsuite/>'],
    ['malformed comment', '<!--two--words--><testsuite/>'],
    ['doctype without a name', '<!DOCTYPE ><testsuite/>'],
    ['doctype with a different root name', '<!DOCTYPE testsuites><testsuite/>'],
    ['forbidden character reference', '<testsuite><testcase name="&#0;"/></testsuite>'],
  ])('rejects malformed XML: %s', (_label, value) => {
    fails(xml(value), 'invalid_input');
  });

  it('rejects invalid UTF-8 bytes', () => {
    fails(new Uint8Array([0x3c, 0x74, 0xff, 0x3e]), 'invalid_input');
  });

  it('rejects other XML roots as an unsupported format', () => {
    fails(xml('<coverage/>'), 'unsupported_format');
  });

  it('bounds size and nesting depth', () => {
    fails(new Uint8Array(JUNIT_MAX_BYTES + 1), 'size_limit');
    const depth = JUNIT_MAX_DEPTH;
    const nested = '<testsuite>'.repeat(depth) + '</testsuite>'.repeat(depth);
    fails(xml(`<testsuites>${nested}</testsuites>`), 'depth_limit');
  });

  it('rejects invalid provenance and invalid changed lines before parsing', () => {
    expect(() =>
      normalizeJunit(suite('<testcase name="t"/>'), { ...provenance, toolName: ' ' }, changes),
    ).toThrow(expect.objectContaining({ reason: 'invalid_provenance' }));
    fails(suite('<testcase name="t"/>'), 'invalid_changed_lines', [
      { path: 'src/a.ts', lines: [{ start: 5, end: 4 }] },
    ]);
    fails(suite('<testcase name="t"/>'), 'invalid_changed_lines', [{ path: '../a.ts', lines: [] }]);
    fails(suite('<testcase name="t"/>'), 'invalid_changed_lines', [
      { path: 'a.ts', lines: [] },
      { path: 'a.ts', lines: [] },
    ]);
  });
});

describe('JUnit aggregate and structure validation', () => {
  it.each(['testsuite', 'testsuites'])('rejects contradictory optional counters on %s', (root) => {
    const body = '<testcase name="t"/>';
    const children = root === 'testsuite' ? body : `<testsuite>${body}</testsuite>`;
    for (const attribute of ['tests="2"', 'failures="1"', 'errors="1"', 'skipped="1"'])
      fails(xml(`<${root} ${attribute}>${children}</${root}>`), 'invalid_junit');
  });

  it.each(['-1', '1.5', '01', 'x', '', '9007199254740992'])(
    'rejects malformed aggregate counter %s',
    (value) => {
      for (const attribute of ['tests', 'failures', 'errors', 'skipped'])
        fails(
          xml(`<testsuite ${attribute}="${value}"><testcase name="t"/></testsuite>`),
          'invalid_junit',
        );
    },
  );

  it('validates optional counters over each complete nested-suite subtree exactly once', () => {
    const result = normalizeJunit(
      xml(
        '<testsuites tests="5" failures="1" errors="1" skipped="1">' +
          '<testsuite tests="4" failures="1" errors="1" skipped="1">' +
          '<testcase name="parent pass"/>' +
          '<testsuite tests="3" failures="1" errors="1" skipped="1">' +
          '<testcase name="fail"><failure/></testcase>' +
          '<testcase name="error"><error/></testcase>' +
          '<testsuite tests="1" failures="0" errors="0" skipped="1">' +
          '<testcase name="skip"><skipped/></testcase>' +
          '</testsuite></testsuite></testsuite>' +
          '<testsuite tests="1"><testcase name="sibling pass"/></testsuite>' +
          '</testsuites>',
      ),
      provenance,
      changes,
    );
    expect(result.summary).toEqual({
      tests: 5,
      passed: 2,
      failed: 1,
      error: 1,
      skipped: 1,
      failingOnChangedLines: 0,
    });
  });

  it.each([
    [
      'ancestor omits nested cases',
      '<testsuite tests="1"><testcase name="parent"/><testsuite><testcase name="nested"/></testsuite></testsuite>',
    ],
    [
      'nested suite contradicts root',
      '<testsuites tests="1" failures="1"><testsuite failures="0"><testcase name="t"><failure/></testcase></testsuite></testsuites>',
    ],
    ['zero tests hides a case', '<testsuite tests="0"><testcase name="t"/></testsuite>'],
  ])('rejects nested aggregate inconsistency: %s', (_label, report) => {
    fails(xml(report), 'invalid_junit');
  });

  it('accepts absent counters and individually supplied zero counters', () => {
    const report =
      '<testsuite failures="0" errors="0" skipped="0">' +
      '<testsuite tests="0" failures="0" errors="0" skipped="0"/>' +
      '<testsuite><testcase name="t"/></testsuite></testsuite>';
    expect(normalizeJunit(xml(report), provenance, changes).summary.passed).toBe(1);
  });

  it.each([
    [
      'nested testcase',
      '<testcase name="outer"><testcase name="nested"><failure/></testcase></testcase>',
    ],
    ['suite outcome', '<error message="setup failed"/><testcase name="t"/>'],
    ['wrapped outcome', '<testcase name="t"><properties><failure/></properties></testcase>'],
    ['result in output', '<testcase name="t"><system-out><error/></system-out></testcase>'],
    ['nested outcome', '<testcase name="t"><failure><error/></failure></testcase>'],
    [
      'suite inside case',
      '<testcase name="t"><testsuite><testcase name="nested"/></testsuite></testcase>',
    ],
    [
      'nested root',
      '<testsuites><testsuite><testcase name="nested"/></testsuite></testsuites><testcase name="t"/>',
    ],
    [
      'unknown wrapper',
      '<extension><testcase name="hidden"><failure/></testcase></extension><testcase name="t"/>',
    ],
  ])('rejects unsupported result-bearing structure: %s', (_label, body) => {
    fails(xml(`<testsuite>${body}</testsuite>`), 'invalid_junit');
  });

  it('rejects testcases and outcomes directly under a testsuites root', () => {
    for (const misplaced of ['<testcase name="hidden"><failure/></testcase>', '<failure/>'])
      fails(
        xml(`<testsuites>${misplaced}<testsuite><testcase name="t"/></testsuite></testsuites>`),
        'invalid_junit',
      );
  });

  it('allows benign properties and output markup without interpreting it as results', () => {
    const result = normalizeJunit(
      xml(
        '<testsuites><properties><property name="seed" value="1"/></properties><testsuite>' +
          '<system-out><log>setup output</log></system-out><testcase name="t">' +
          '<properties><property name="tag"><value>unit</value></property></properties>' +
          '<system-err>diagnostic</system-err><failure><detail>stack trace</detail></failure>' +
          '</testcase></testsuite></testsuites>',
      ),
      provenance,
      changes,
    );
    expect(result.summary).toMatchObject({ tests: 1, failed: 1, passed: 0 });
  });
});
