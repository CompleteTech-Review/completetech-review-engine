import { describe, expect, it } from 'vitest';
import { FORMATJS_PARITY_LIMITS } from '../src/formatjs-placeholder-parity.js';
import { compareIcuBranchFormatStyleDrift } from '../src/icu-branch-format-style-drift.js';
import type {
  IcuFormatStyleArgument as Argument,
  IcuFormatStyleBranch,
  IcuFormatStyleObservation,
  IcuFormatStyleParityInput,
} from '../src/icu-format-style-parity.js';

const branch = (selector: string, ...args: Argument[]): IcuFormatStyleBranch => ({
  selector,
  arguments: args,
});
const select = (name: string, ...branches: IcuFormatStyleBranch[]): Argument => ({
  kind: 'select',
  name,
  branches,
});
const date = (style: string): Argument => ({
  name: 'when',
  kind: 'date',
  formatting: { status: 'available', style },
});
const dates = (a: string, b: string) =>
  select('mode', branch('full', date(a)), branch('other', date(b)));
const message = (args: Argument[], file: string, line: number): IcuFormatStyleObservation => ({
  id: 'notice',
  status: 'parsed',
  location: { file, line, column: 2 },
  arguments: args,
});
const input = (source: Argument[], target: Argument[]): IcuFormatStyleParityInput => ({
  targetLocale: 'fr',
  requiredMessageIds: ['notice'],
  sourceComplete: true,
  targetComplete: true,
  source: [message(source, 'en.json', 3)],
  target: [message(target, 'fr.json', 7)],
});
const run = (source: Argument[], target: Argument[]) =>
  compareIcuBranchFormatStyleDrift(input(source, target));

describe('ICU select branch format style drift', () => {
  it('locates both sides of a date style exchange regardless of branch order', () => {
    const result = run([dates('long', 'short')], [dates('short', 'long')]);
    const common = {
      code: 'branch-format-style-drift',
      messageId: 'notice',
      argument: 'when',
      argumentKind: 'date',
      sourceLocation: { file: 'en.json', line: 3, column: 2 },
      targetLocation: { file: 'fr.json', line: 7, column: 2 },
      sourceDefault: false,
      targetDefault: false,
    };
    expect(result).toEqual({
      targetLocale: 'fr',
      validatorVersion: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'checked',
      diagnostics: [
        { ...common, selectorPath: ['mode', 'full'], sourceStyle: 'long', targetStyle: 'short' },
        { ...common, selectorPath: ['mode', 'other'], sourceStyle: 'short', targetStyle: 'long' },
      ],
    });
    const reversed = select('mode', branch('other', date('long')), branch('full', date('short')));
    expect(run([dates('long', 'short')], [reversed])).toEqual(result);
  });

  it('keeps identically named nested selectors in their enclosing branches', () => {
    const nested = (a: string, b: string) =>
      select('role', branch('staff', dates(a, b)), branch('other', dates('short', 'long')));
    expect(run([nested('long', 'short')], [nested('short', 'long')]).diagnostics).toMatchObject([
      {
        selectorPath: ['role', 'staff', 'mode', 'full'],
        sourceStyle: 'long',
        targetStyle: 'short',
      },
      {
        selectorPath: ['role', 'staff', 'mode', 'other'],
        sourceStyle: 'short',
        targetStyle: 'long',
      },
    ]);
  });

  it('cancels equal occurrences before comparing repeated styles with the same local sets', () => {
    const repeated = (a: string, b: string) =>
      select(
        'mode',
        branch('full', date('short'), date(a), date('long')),
        branch('other', date('long'), date('short'), date(b)),
      );
    expect(run([repeated('long', 'short')], [repeated('short', 'long')]).diagnostics).toMatchObject(
      [
        { selectorPath: ['mode', 'full'], sourceStyle: 'long', targetStyle: 'short' },
        { selectorPath: ['mode', 'other'], sourceStyle: 'short', targetStyle: 'long' },
      ],
    );
  });

  it('separates names and kinds even when the combined styles at each path are identical', () => {
    const mixed = (key: string, a: string, b: string) =>
      branch(
        key,
        date(a),
        { ...date(b), kind: 'time' },
        { ...date(b), name: 'end' },
        { ...date(a), name: 'end', kind: 'time' },
      );
    const left = () => select('mode', mixed('a', 'short', 'long'), mixed('b', 'long', 'short'));
    const right = () => select('mode', mixed('b', 'short', 'long'), mixed('a', 'long', 'short'));
    const result = run([left()], [right()]);
    expect(result.diagnostics).toHaveLength(8);
    expect(result.diagnostics.slice(0, 4)).toMatchObject([
      { argument: 'end', argumentKind: 'date', sourceStyle: 'long', targetStyle: 'short' },
      { argument: 'end', argumentKind: 'time', sourceStyle: 'short', targetStyle: 'long' },
      { argument: 'when', argumentKind: 'date', sourceStyle: 'short', targetStyle: 'long' },
      { argument: 'when', argumentKind: 'time', sourceStyle: 'long', targetStyle: 'short' },
    ]);
  });

  it('keeps an exchange separate from other required messages and sorts by ID', () => {
    const data = input([dates('long', 'short')], [dates('short', 'long')]);
    const result = compareIcuBranchFormatStyleDrift({
      ...data,
      source: [...data.source, { ...message([], 'en.json', 1), id: 'absent' }],
      requiredMessageIds: ['notice', 'absent'],
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        { code: 'missing-message', messageId: 'absent' },
        { code: 'branch-format-style-drift', messageId: 'notice', selectorPath: ['mode', 'full'] },
        { code: 'branch-format-style-drift', messageId: 'notice', selectorPath: ['mode', 'other'] },
      ],
    });
  });

  it('ignores local reordering and normalizes skeletons and style whitespace without mutation', () => {
    const number = (skeleton: string): Argument => ({
      kind: 'number',
      name: 'value',
      formatting: { status: 'available', skeleton },
    });
    const data = input(
      [
        select(
          'mode',
          branch('other', date(' long '), number(':: currency/USD   compact-short'), date('short')),
        ),
      ],
      [
        select(
          'mode',
          branch('other', date('short'), date('long'), number('currency/USD compact-short')),
        ),
      ],
    );
    const before = structuredClone(data);
    expect(compareIcuBranchFormatStyleDrift(data)).toMatchObject({
      status: 'checked',
      diagnostics: [],
    });
    expect(data).toEqual(before);
  });

  it('distinguishes default time formatting from an explicit skeleton', () => {
    const time = (): Argument => ({ kind: 'time', name: 'when' });
    const explicit = (): Argument => ({
      ...time(),
      formatting: { status: 'available', skeleton: ':: HHmm' },
    });
    expect(
      run(
        [select('view', branch('a', time()), branch('b', explicit()))],
        [select('view', branch('a', explicit()), branch('b', time()))],
      ).diagnostics,
    ).toMatchObject([
      { argumentKind: 'time', sourceDefault: true, targetDefault: false, targetSkeleton: 'HHmm' },
      { argumentKind: 'time', sourceDefault: false, targetDefault: true, sourceSkeleton: 'HHmm' },
    ]);
  });

  it('requires the entire message multiset, including counts, names and kinds, to match', () => {
    for (const extra of [
      [date('short'), date('short'), date('long')],
      [{ ...date('long'), name: 'end' }, date('short')],
      [{ ...date('long'), kind: 'time' }, date('short')],
      [date('long'), date('medium')],
    ]) {
      expect(
        run(
          [dates('long', 'short'), date('short'), date('long')],
          [dates('short', 'long'), ...extra],
        ),
      ).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'uncertain-comparison' }],
      });
    }
  });

  it('does not infer a branch exchange from root, missing branch or missing argument compensation', () => {
    const short = branch('a', date('short'));
    const long = branch('a', date('long'));
    expect(
      run([select('mode', short), date('long')], [select('mode', long), date('short')]).diagnostics,
    ).toEqual([]);
    expect(
      run(
        [select('mode', short, branch('b', date('long')))],
        [select('mode', long, branch('c', date('short')))],
      ).diagnostics,
    ).toEqual([]);
    expect(
      run(
        [select('mode', short, branch('b', date('long')), branch('c'))],
        [select('mode', long, branch('b'), branch('c', date('short')))],
      ).diagnostics,
    ).toEqual([]);
  });

  it.each(['plural', 'selectordinal'])('does not pair selects behind %s', (kind) => {
    const wrap = (arg: Argument) => ({ kind, name: 'n', branches: [branch('other', arg)] });
    expect(run([wrap(dates('long', 'short'))], [wrap(dates('short', 'long'))]).diagnostics).toEqual(
      [],
    );
  });

  it('distinguishes missing translations and incomplete inventories from drift', () => {
    const data = { ...input([dates('long', 'short')], []), target: [] };
    expect(compareIcuBranchFormatStyleDrift(data)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'missing-message', messageId: 'notice' }],
    });
    expect(
      compareIcuBranchFormatStyleDrift({ ...data, targetComplete: false }).diagnostics,
    ).toMatchObject([{ code: 'unknown-message' }]);
  });

  it.each(['unsupported', 'unavailable'] as const)(
    'keeps %s parses inconclusive and omits raw reasons',
    (status) => {
      const data = input([dates('long', 'short')], []);
      const result = compareIcuBranchFormatStyleDrift({
        ...data,
        target: [
          {
            id: 'notice',
            location: { file: 'fr.json', line: 1 },
            status,
            reason: 'private message',
          },
        ],
      });
      expect(result).toMatchObject({
        status: 'inconclusive',
        evidenceLevel: 'static_tool',
        diagnostics: [
          { code: status === 'unsupported' ? 'unsupported-syntax' : 'syntax-unavailable' },
        ],
      });
      expect(JSON.stringify(result)).not.toContain('private message');
    },
  );

  it('declines unsupported trees, unavailable metadata and ambiguous select paths', () => {
    const source = [dates('long', 'short')];
    for (const [arg, code] of [
      [{ kind: 'custom', name: 'x' }, 'unsupported-syntax'],
      [select('empty'), 'unsupported-syntax'],
      [
        { kind: 'date', name: 'when', formatting: { status: 'unavailable' } },
        'format-metadata-unavailable',
      ],
      [select('mode', branch('other')), 'uncertain-comparison'],
      [select('other', branch('a'), branch('a')), 'uncertain-comparison'],
    ] as const) {
      expect(run(source, [dates('short', 'long'), arg])).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code }],
      });
    }
  });

  it('bounds diagnostics even for repeated exchanges within the input limits', () => {
    const { maxDiagnostics, maxArgumentsPerNode } = FORMATJS_PARITY_LIMITS;
    const many = (a: string, b: string) =>
      select(
        'mode',
        ...Array.from(
          { length: 2 * (Math.floor(maxDiagnostics / (2 * maxArgumentsPerNode)) + 1) },
          (_, index) =>
            branch(
              String(index),
              ...Array.from({ length: maxArgumentsPerNode }, () => date(index % 2 ? a : b)),
            ),
        ),
      );
    expect(() => run([many('long', 'short')], [many('short', 'long')])).toThrow('resource limit');
  });

  it('rejects malformed metadata and bounds styles, argument lists and nesting', () => {
    expect(() =>
      run([{ kind: 'date', name: 'x', formatting: { status: 'available' } }], []),
    ).toThrow('invalid input');
    expect(() => run([date(' '.repeat(FORMATJS_PARITY_LIMITS.maxSelectorLength + 1))], [])).toThrow(
      'resource limit',
    );
    expect(() =>
      run(
        Array.from({ length: FORMATJS_PARITY_LIMITS.maxArgumentsPerNode + 1 }, () => date('long')),
        [],
      ),
    ).toThrow('resource limit');
    let deep = date('long');
    for (let i = 0; i <= FORMATJS_PARITY_LIMITS.maxNestingDepth; i++)
      deep = select('mode', branch('other', deep));
    expect(() => run([deep], [])).toThrow('resource limit');
  });
});
