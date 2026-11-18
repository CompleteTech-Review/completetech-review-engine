import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHANGED_MAX_LINES, type ChangedFile, type LineRange } from '../src/changed-lines.js';
import { COVERAGE_MAX_BYTES, normalizeCoverage, type CoverageFormat } from '../src/coverage.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const provenance: TrustedToolProvenance = { toolName: 'c8', toolVersion: '10.1.0', tier: 1 };
const fixture = (name: string) =>
  readFileSync(new URL(`../../../fixtures/evidence/${name}`, import.meta.url));
const bytes = (value: string) => Buffer.from(value);

function fails(
  input: Uint8Array,
  format: CoverageFormat,
  reason: NormalizationError['reason'],
  changed: ChangedFile[] = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
): void {
  try {
    normalizeCoverage(input, provenance, changed, { format });
    expect.fail('expected normalization failure');
  } catch (error) {
    expect(error).toBeInstanceOf(NormalizationError);
    expect((error as NormalizationError).reason).toBe(reason);
  }
}

describe.each([
  ['lcov', 'coverage.lcov', 'src/parser.ts'],
  ['cobertura-xml', 'coverage-cobertura.xml', 'src/parser.py'],
] as const)('%s coverage normalization', (format, name, path) => {
  it('classifies changed lines as covered, uncovered or not instrumented', () => {
    const result = normalizeCoverage(
      fixture(name),
      provenance,
      [
        { path, lines: [{ start: 2, end: 6 }] },
        { path: 'src/missing.ts', lines: [{ start: 1, end: 2 }] },
      ],
      { format },
    );
    expect(result).toEqual({
      format,
      source: 'test',
      evidenceLevel: 'test_reproduced',
      tier: 1,
      tool: { name: 'c8', version: '10.1.0' },
      summary: {
        reportedFiles: format === 'lcov' ? 2 : 1,
        changedLines: 7,
        changedLinesCovered: 2,
        changedLinesUncovered: 1,
        changedLinesNotInstrumented: 4,
      },
      files: [
        {
          path,
          reported: true,
          covered: [
            { start: 2, end: 2 },
            { start: 5, end: 5 },
          ],
          uncovered: [{ start: 3, end: 3 }],
          notInstrumented: [
            { start: 4, end: 4 },
            { start: 6, end: 6 },
          ],
        },
        {
          path: 'src/missing.ts',
          reported: false,
          covered: [],
          uncovered: [],
          notInstrumented: [{ start: 1, end: 2 }],
        },
      ].sort((left, right) => (left.path < right.path ? -1 : 1)),
    });
    expect(Object.isFrozen(result.files)).toBe(true);
  });
});

describe('coverage report validation', () => {
  it('reads LCOV header comments and per-file versions without trimming source paths', () => {
    const path = ' src/a,b.ts ';
    const input = bytes(
      [
        '#generated report',
        'TN:unit',
        'SF:' + path,
        'VER:revision-1',
        'DA:1,1',
        'end_of_record',
        '',
      ].join('\r\n'),
    );
    const result = normalizeCoverage(
      input,
      provenance,
      [path, path.trim()].map((path) => ({ path, lines: [{ start: 1, end: 1 }] })),
      { format: 'lcov' },
    );
    expect(result.files).toEqual([
      { path, reported: true, covered: [{ start: 1, end: 1 }], uncovered: [], notInstrumented: [] },
      {
        path: path.trim(),
        reported: false,
        covered: [],
        uncovered: [],
        notInstrumented: [{ start: 1, end: 1 }],
      },
    ]);
  });

  it('strips the trusted checkout root and merges duplicate lcov records', () => {
    const input = bytes(
      'SF:/ci/repo/src/a.ts\nDA:1,0\nend_of_record\nSF:./src/a.ts\nDA:1,2\nend_of_record\n',
    );
    const result = normalizeCoverage(
      input,
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      { format: 'lcov', repositoryRoot: '/ci/repo' },
    );
    expect(result.files[0]!.covered).toEqual([{ start: 1, end: 1 }]);
    fails(input, 'lcov', 'invalid_coverage');
  });

  it('reads a file version after DA and before end_of_record', () => {
    const result = normalizeCoverage(
      bytes('SF:src/a.ts\nDA:1,1\nLF:1\nLH:1\nVER:rev\nend_of_record\n'),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      { format: 'lcov' },
    );
    expect(result.files[0]?.covered).toEqual([{ start: 1, end: 1 }]);
  });

  it('rejects sparse file and range lists with a typed reason', () => {
    const input = bytes('SF:src/a.ts\nDA:1,1\nend_of_record\n');
    fails(input, 'lcov', 'invalid_changed_lines', new Array<ChangedFile>(1));
    fails(input, 'lcov', 'invalid_changed_lines', [
      { path: 'src/a.ts', lines: new Array<LineRange>(1) },
    ]);
  });

  it('caps the aggregate number of raw ranges before merging duplicates', () => {
    const input = bytes('SF:src/a.ts\nDA:1,1\nend_of_record\n');
    const range = { start: 1, end: 1 };
    fails(input, 'lcov', 'invalid_changed_lines', [
      { path: 'src/a.ts', lines: Array<LineRange>(CHANGED_MAX_LINES / 2).fill(range) },
      { path: 'src/b.ts', lines: Array<LineRange>(CHANGED_MAX_LINES / 2 + 1).fill(range) },
    ]);
  });

  it('merges only compatible explicit LCOV source identities', () => {
    const section = (version: string, checksum: string, hits: number) =>
      ['SF:src/a.ts', 'VER:' + version, ['DA:1', hits, checksum].join(','), 'end_of_record'].join(
        '\n',
      ) + '\n';
    const first = section('revision-a', 'line-a', 0);
    const matched = section('revision-a', 'line-a', 1);
    const report = normalizeCoverage(
      bytes(first + matched),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      { format: 'lcov' },
    );
    expect(report.files.find((file) => file.path === 'src/a.ts')?.covered).toEqual([
      { start: 1, end: 1 },
    ]);
    fails(bytes(first + section('revision-b', 'line-a', 1)), 'lcov', 'invalid_coverage');
    fails(bytes(first + section('revision-a', 'line-b', 1)), 'lcov', 'invalid_coverage');
  });

  it('rejects a truncated lcov record whose LF/LH totals disagree', () => {
    fails(fixture('coverage-truncated.lcov'), 'lcov', 'invalid_coverage');
    fails(bytes('SF:src/a.ts\nDA:1,1\nLF:2\nend_of_record\n'), 'lcov', 'invalid_coverage');
    fails(bytes('SF:src/a.ts\nDA:1,0\nLH:1\nend_of_record\n'), 'lcov', 'invalid_coverage');
  });

  it.each([
    ['DA outside a record', 'DA:1,1\n'],
    ['VER before SF', 'VER:rev\nSF:src/a.ts\nend_of_record\n'],
    ['VER after end_of_record', 'SF:src/a.ts\nend_of_record\nVER:rev\n'],
    ['duplicate LF', 'SF:src/a.ts\nDA:1,1\nLF:2\nLF:1\nend_of_record\n'],
    ['duplicate LH', 'SF:src/a.ts\nDA:1,1\nLH:0\nLH:1\nend_of_record\n'],
    ['duplicate VER', 'SF:src/a.ts\nVER:rev\nVER:rev\nend_of_record\n'],
    ['nested SF', 'SF:src/a.ts\nSF:src/b.ts\nend_of_record\n'],
    ['indexed SF', 'SF:12,src/a.ts\nDA:1,1\nend_of_record\n'],
    ['unknown key', 'SF:src/a.ts\nXX:1\nend_of_record\n'],
    ['line without key', 'SF:src/a.ts\ngarbage\nend_of_record\n'],
    ['negative hits', 'SF:src/a.ts\nDA:1,-1\nend_of_record\n'],
    ['fractional hits', 'SF:src/a.ts\nDA:1,1.5\nend_of_record\n'],
    ['zero line', 'SF:src/a.ts\nDA:0,1\nend_of_record\n'],
    ['extra DA fields', 'SF:src/a.ts\nDA:1,1,abc,def\nend_of_record\n'],
    ['absolute path', 'SF:/etc/passwd\nDA:1,1\nend_of_record\n'],
    ['traversal', 'SF:../a.ts\nDA:1,1\nend_of_record\n'],
    ['stray end_of_record', 'end_of_record\n'],
    ['empty report', '\n\n'],
  ])('rejects malformed lcov: %s', (_label, value) => {
    fails(bytes(value), 'lcov', 'invalid_coverage');
  });

  it('accepts an lcov DA checksum field', () => {
    const result = normalizeCoverage(
      bytes('SF:src/a.ts\nDA:1,4,abcdef\nend_of_record\n'),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      { format: 'lcov' },
    );
    expect(result.summary.changedLinesCovered).toBe(1);
  });

  it.each([
    [
      'missing filename',
      '<coverage><packages><package><classes><class/></classes></package></packages></coverage>',
    ],
    [
      'invalid hits',
      '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="1" hits="x"/></lines></class></classes></package></packages></coverage>',
    ],
    [
      'invalid number',
      '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="0" hits="1"/></lines></class></classes></package></packages></coverage>',
    ],
    [
      'absolute filename',
      '<coverage><packages><package><classes><class filename="/abs/a.ts"/></classes></package></packages></coverage>',
    ],
    ['no classes', '<coverage><packages/></coverage>'],
  ])('rejects malformed Cobertura: %s', (_label, value) => {
    fails(bytes(value), 'cobertura-xml', 'invalid_coverage');
  });

  const cobertura = (classes: string, attributes = '', packageAttributes = '') =>
    bytes(
      `<coverage ${attributes}><packages><package ${packageAttributes}><classes>${classes}</classes></package></packages></coverage>`,
    );
  const coberturaClass = (body: string, attributes = '', filename = 'src/a.ts') =>
    `<class filename="${filename}" ${attributes}>${body}</class>`;
  const coveredLine = '<line number="1" hits="1"/>';
  const uncoveredLine = '<line number="2" hits="0"/>';
  const twoLines = `<lines>${coveredLine}${uncoveredLine}</lines>`;

  it.each([
    ['directly under class', `${twoLines}${uncoveredLine}`],
    ['inside an extension', `<lines>${coveredLine}<extension>${uncoveredLine}</extension></lines>`],
    ['inside sources', `${twoLines}<sources><source>${uncoveredLine}</source></sources>`],
    [
      'inside a method extension',
      `${twoLines}<methods><method><extension>${uncoveredLine}</extension></method></methods>`,
    ],
    [
      'inside branch metadata',
      `<lines>${coveredLine}<line number="2" hits="0"><conditions><condition>${coveredLine}</condition></conditions></line></lines>`,
    ],
    ['in a duplicate lines container', `${twoLines}<lines>${coveredLine}</lines>`],
    ['with unsupported text', `<lines>unexpected${coveredLine}</lines>`],
    [
      'with malformed ignored method hits',
      `${twoLines}<methods><method><lines><line number="1" hits="bogus"/></lines></method></methods>`,
    ],
    [
      'with malformed ignored method number',
      `${twoLines}<methods><method><lines><line number="0" hits="1"/></lines></method></methods>`,
    ],
    [
      'with method-only evidence',
      `${twoLines}<methods><method><lines><line number="3" hits="1"/></lines></method></methods>`,
    ],
  ])('rejects misplaced or malformed Cobertura line evidence: %s', (_label, body) => {
    fails(cobertura(coberturaClass(body)), 'cobertura-xml', 'invalid_coverage');
  });

  it.each([
    ['lines-valid="3"'],
    ['lines-covered="0"'],
    ['lines-covered="3"'],
    ['lines-valid="02"'],
    ['lines-covered="+1"'],
    ['lines-covered="1.0"'],
    ['lines-valid="-1"'],
    ['lines-valid="1000000000000000"'],
    ['lines-valid=""'],
  ])('rejects contradictory or malformed Cobertura root counters: %s', (attributes) => {
    fails(cobertura(coberturaClass(twoLines), attributes), 'cobertura-xml', 'invalid_coverage');
  });

  it.each([
    '0',
    '1',
    '0.4',
    '0.6',
    '0.4999',
    '0.500000000000001',
    'NaN',
    '-0.5',
    '1.1',
    '5e-1',
    ' 0.5',
    '.5',
    '0.5000000000000000',
  ])(
    'rejects contradictory or unsupported Cobertura line-rate %s at every aggregate scope',
    (rate) => {
      fails(
        cobertura(coberturaClass(twoLines), `line-rate="${rate}"`),
        'cobertura-xml',
        'invalid_coverage',
      );
      fails(
        cobertura(coberturaClass(twoLines), '', `line-rate="${rate}"`),
        'cobertura-xml',
        'invalid_coverage',
      );
      fails(
        cobertura(coberturaClass(twoLines, `line-rate="${rate}"`)),
        'cobertura-xml',
        'invalid_coverage',
      );
    },
  );

  it('rejects result-bearing elements outside the supported coverage hierarchy', () => {
    const valid =
      '<packages><package><classes>' + coberturaClass(twoLines) + '</classes></package></packages>';
    for (const misplaced of [
      uncoveredLine,
      `<extension>${uncoveredLine}</extension>`,
      `<sources><source>${uncoveredLine}</source></sources>`,
      valid,
    ]) {
      fails(
        bytes(`<coverage>${valid}${misplaced}</coverage>`),
        'cobertura-xml',
        'invalid_coverage',
      );
    }
  });

  it.each([
    ['one text chunk', ' '.repeat(4096) + 'unexpected'],
    ['decoded entity', ' '.repeat(4097) + '&#117;'],
    ['one CDATA chunk', '<![CDATA[' + ' '.repeat(4096) + 'unexpected]]>'],
    ['later CDATA chunk', ' '.repeat(4096) + '<![CDATA[unexpected]]>'],
    ['mixed text and CDATA', ' '.repeat(2048) + '<![CDATA[' + ' '.repeat(2048) + ']]>unexpected'],
    ['after comment and child', ' '.repeat(4096) + '<!--separator-->' + coveredLine + 'unexpected'],
    ['non-XML whitespace', ' '.repeat(4096) + '&#160;'],
  ])('rejects Cobertura structural text beyond the retained prefix: %s', (_label, text) => {
    fails(
      cobertura(coberturaClass(`<lines>${text}${coveredLine}</lines>`)),
      'cobertura-xml',
      'invalid_coverage',
    );
  });

  it.each([
    ['text', ' \t\r\n'.repeat(2048)],
    ['CDATA', '<![CDATA[' + ' \t\r\n'.repeat(2048) + ']]>'],
    [
      'decoded and mixed chunks',
      '&#32;'.repeat(4096) + '<!--separator--><![CDATA[ \t\n]]>&#13;&#10;',
    ],
  ])('accepts long Cobertura structural XML whitespace: %s', (_label, whitespace) => {
    const result = normalizeCoverage(
      cobertura(coberturaClass(`<lines>${whitespace}${coveredLine}${whitespace}</lines>`)),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      { format: 'cobertura-xml' },
    );
    expect(result.summary.changedLinesCovered).toBe(1);
  });

  it('keeps long source text inert even when its non-whitespace lies beyond the prefix', () => {
    const input = `<coverage><sources><source>${' '.repeat(4096)}ignored/source</source></sources><packages><package><classes>${coberturaClass(twoLines)}</classes></package></packages></coverage>`;
    const result = normalizeCoverage(bytes(input), provenance, [], { format: 'cobertura-xml' });
    expect(result.summary.reportedFiles).toBe(1);
  });

  it('accepts optional zero, uncovered and covered Cobertura totals independently', () => {
    for (const [body, attributes] of [
      ['', 'lines-valid="0" lines-covered="0" line-rate="0"'],
      ['<lines>' + uncoveredLine + '</lines>', 'lines-valid="1" lines-covered="0" line-rate="0.0"'],
      ['<lines>' + coveredLine + '</lines>', 'lines-valid="1" lines-covered="1" line-rate="1.0"'],
      [twoLines, 'lines-valid="2"'],
      [twoLines, 'lines-covered="1"'],
    ] as const) {
      const result = normalizeCoverage(
        cobertura(coberturaClass(body), attributes),
        provenance,
        [],
        { format: 'cobertura-xml' },
      );
      expect(result.summary.reportedFiles).toBe(1);
    }
  });

  it('ignores valid method duplicates and source paths while validating class evidence', () => {
    const result = normalizeCoverage(
      bytes(
        `<coverage lines-valid="2" lines-covered="1" line-rate="0.5"><sources><source>../../ignored</source><source>/also/ignored</source></sources><packages><package line-rate="0.5"><classes>${coberturaClass(`${twoLines}<methods><method><lines><line number="1" hits="99"/><line number="2" hits="88"/></lines></method></methods>`, 'line-rate="0.5"')}</classes></package></packages></coverage>`,
      ),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }],
      { format: 'cobertura-xml' },
    );
    expect(result.files[0]).toMatchObject({
      covered: [{ start: 1, end: 1 }],
      uncovered: [{ start: 2, end: 2 }],
    });
  });

  it('accepts supported condition metadata without interpreting branch coverage', () => {
    const body =
      '<lines><line number="1" hits="1" branch="true" condition-coverage="50% (1/2)"><conditions><condition number="0" type="jump" coverage="50%"/></conditions></line></lines>';
    const result = normalizeCoverage(
      cobertura(coberturaClass(body), 'lines-valid="1" lines-covered="1"'),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      { format: 'cobertura-xml' },
    );
    expect(result.summary.changedLinesCovered).toBe(1);
  });

  it.each(['1', '0.5'])('rejects nonzero rates for empty Cobertura scopes: %s', (rate) => {
    fails(
      cobertura(coberturaClass(''), `line-rate="${rate}"`),
      'cobertura-xml',
      'invalid_coverage',
    );
    fails(
      cobertura(coberturaClass(''), '', `line-rate="${rate}"`),
      'cobertura-xml',
      'invalid_coverage',
    );
    fails(
      cobertura(coberturaClass('', `line-rate="${rate}"`)),
      'cobertura-xml',
      'invalid_coverage',
    );
  });

  it.each(['0.6666', '0.6667', '0.67'])(
    'accepts bounded rounding or truncation of Cobertura rates: %s',
    (rate) => {
      const body = `<lines>${coveredLine}${uncoveredLine}<line number="3" hits="1"/></lines>`;
      const result = normalizeCoverage(
        cobertura(
          coberturaClass(body, `line-rate="${rate}"`),
          `lines-valid="3" lines-covered="2" line-rate="${rate}"`,
          `line-rate="${rate}"`,
        ),
        provenance,
        [],
        { format: 'cobertura-xml' },
      );
      expect(result.summary.reportedFiles).toBe(1);
    },
  );

  it('accounts unique canonical file/line pairs across overlapping classes and packages', () => {
    const first = coberturaClass(
      `<lines>${coveredLine}${coveredLine}${uncoveredLine}</lines>`,
      'line-rate="0.5"',
    );
    const second = coberturaClass(
      '<lines><line number="2" hits="1"/></lines>',
      'line-rate="1"',
      './src/a.ts',
    );
    const third = coberturaClass(
      '<lines><line number="1" hits="0"/></lines>',
      'line-rate="0"',
      'src/b.ts',
    );
    const result = normalizeCoverage(
      bytes(
        `<coverage lines-valid="3" lines-covered="2" line-rate="0.6667"><packages><package line-rate="1"><classes>${first}${second}</classes></package><package line-rate="0.5"><classes>${second}${third}</classes></package></packages></coverage>`,
      ),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }],
      { format: 'cobertura-xml' },
    );
    expect(result.files[0]?.covered).toEqual([{ start: 1, end: 2 }]);
    fails(
      cobertura(first + second, 'lines-valid="3" lines-covered="2"'),
      'cobertura-xml',
      'invalid_coverage',
    );
  });

  it('rejects malformed XML, wrong roots and DTD internal subsets with typed reasons', () => {
    fails(bytes('<coverage><packages></coverage>'), 'cobertura-xml', 'invalid_input');
    fails(bytes('<testsuites/>'), 'cobertura-xml', 'unsupported_format');
    fails(
      bytes(
        '<!DOCTYPE coverage [<!ENTITY x SYSTEM "file:///etc/passwd">]><coverage>&x;</coverage>',
      ),
      'cobertura-xml',
      'invalid_input',
    );
  });

  it('rejects unknown formats, oversized input and invalid UTF-8', () => {
    expect(() =>
      normalizeCoverage(bytes(''), provenance, [], {
        format: 'jacoco' as CoverageFormat,
      }),
    ).toThrow(expect.objectContaining({ reason: 'unsupported_format' }));
    fails(new Uint8Array(COVERAGE_MAX_BYTES + 1), 'lcov', 'size_limit');
    fails(new Uint8Array([0x53, 0x46, 0x3a, 0xff]), 'lcov', 'invalid_input');
  });

  it('rejects changed lines beyond the bound', () => {
    fails(bytes('SF:src/a.ts\nDA:1,1\nend_of_record\n'), 'lcov', 'invalid_changed_lines', [
      { path: 'src/a.ts', lines: [{ start: 1, end: 200_001 }] },
    ]);
  });
});
