import { describe, expect, it } from 'vitest';
import { compareIcuPoundOwnerDrift } from '../src/icu-pound-owner-drift.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';
import type { IcuPoundBranchStep, IcuPoundNode } from '../src/icu-pound-owner-drift.js';

const loc = (file: string, line: number) => ({ file, line, column: 1 });
const parsed = (
  id: string,
  arguments_: FormatJsArgument[],
  file = 'en.json',
): FormatJsMessageObservation => ({
  id,
  location: loc(file, 1),
  status: 'parsed',
  arguments: arguments_,
});
const step = (
  kind: IcuPoundBranchStep['kind'],
  argument: string,
  selector: string,
): IcuPoundBranchStep => ({ kind, argument, selector });
const branch = (selector: string, ...arguments_: FormatJsArgument[]) => ({
  selector,
  arguments: arguments_,
});
const plural = (
  name: string,
  branches: NonNullable<FormatJsArgument['branches']>,
  kind: 'plural' | 'selectordinal' = 'plural',
): FormatJsArgument => ({ name, kind, branches });
const pound = (branchPath: IcuPoundBranchStep[], line: number, file = 'en.json'): IcuPoundNode => ({
  branchPath,
  location: loc(file, line),
});
const input = (
  source: FormatJsMessageObservation,
  target: FormatJsMessageObservation,
  sourcePounds: IcuPoundNode[],
  targetPounds: IcuPoundNode[],
  branchCorrespondence: {
    sourcePath: IcuPoundBranchStep[];
    targetPath: IcuPoundBranchStep[];
  }[] = [],
) => ({ source, target, sourcePounds, targetPounds, branchCorrespondence });

describe('ICU pound owner drift', () => {
  it('finds ownership moved from an outer count to an inner count through select', () => {
    const outer = step('plural', 'total', 'other');
    const inner = step('plural', 'unread', 'one');
    const tree = [
      plural('total', [
        branch('other', {
          name: 'view',
          kind: 'select',
          branches: [branch('compact', plural('unread', [branch('one'), branch('other')]))],
        }),
      ]),
    ];
    const sourcePath = [outer, step('select', 'view', 'compact')];
    const targetPath = [outer, step('select', 'view', 'compact'), inner];
    const result = compareIcuPoundOwnerDrift(
      input(
        parsed('notice', tree),
        parsed('notice', tree, 'fr.json'),
        [pound(sourcePath, 4)],
        [pound(targetPath, 5, 'fr.json')],
        [{ sourcePath, targetPath }],
      ),
    );
    expect(result).toMatchObject({
      status: 'checked',
      diagnostics: [
        {
          code: 'pound-owner-changed',
          sourceOwner: 'total',
          targetOwner: 'unread',
          sourceLocation: loc('en.json', 4),
          targetLocation: loc('fr.json', 5),
        },
      ],
    });
  });

  it('ignores escaped literal text because it has no explicit pound node', () => {
    const path = [step('plural', 'count', 'other')];
    const tree = [plural('count', [branch('other')])];
    expect(
      compareIcuPoundOwnerDrift(
        input(
          parsed('escaped', tree),
          parsed('escaped', tree),
          [],
          [],
          [{ sourcePath: path, targetPath: path }],
        ),
      ).diagnostics,
    ).toEqual([]);
  });

  it('matches reordered sibling branches through explicit correspondence', () => {
    const s = [
      plural('count', [
        branch('other', {
          name: 'mode',
          kind: 'select',
          branches: [branch('first'), branch('second')],
        }),
      ]),
    ];
    const t = [
      plural('count', [
        branch('other', {
          name: 'mode',
          kind: 'select',
          branches: [branch('second'), branch('first')],
        }),
      ]),
    ];
    const sp = [step('plural', 'count', 'other'), step('select', 'mode', 'first')];
    const tp = [step('plural', 'count', 'other'), step('select', 'mode', 'first')];
    const result = compareIcuPoundOwnerDrift(
      input(
        parsed('reorder', s),
        parsed('reorder', t),
        [pound(sp, 2)],
        [pound(tp, 3, 'fr.json')],
        [{ sourcePath: sp, targetPath: tp }],
      ),
    );
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('preserves repeated pound substitutions and reports each changed occurrence', () => {
    const sourcePath = [step('plural', 'outer', 'other')];
    const targetPath = [step('plural', 'inner', 'other')];
    const source = [plural('outer', [branch('other')]), plural('inner', [branch('other')])];
    const target = [plural('outer', [branch('other')]), plural('inner', [branch('other')])];
    const result = compareIcuPoundOwnerDrift(
      input(
        parsed('repeated', source),
        parsed('repeated', target),
        [pound(sourcePath, 2), pound(sourcePath, 3)],
        [pound(targetPath, 4, 'fr.json'), pound(targetPath, 5, 'fr.json')],
        [{ sourcePath, targetPath }],
      ),
    );
    expect(result.diagnostics).toHaveLength(2);
    expect(
      result.diagnostics.every((diagnostic) => diagnostic.code === 'pound-owner-changed'),
    ).toBe(true);
  });

  it('leaves ambiguous branch correspondence inconclusive', () => {
    const path = [step('select', 'mode', 'x')];
    const tree = [{ name: 'mode', kind: 'select', branches: [branch('x')] }];
    const result = compareIcuPoundOwnerDrift(
      input(
        parsed('ambiguous', tree),
        parsed('ambiguous', tree),
        [pound(path, 2)],
        [pound(path, 3, 'fr.json')],
        [
          { sourcePath: path, targetPath: path },
          { sourcePath: path, targetPath: path },
        ],
      ),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unsupported-syntax', reason: 'ambiguous-branch-correspondence' }],
    });
  });

  it('does not infer a mapping for unsupported input', () => {
    const source: FormatJsMessageObservation = {
      id: 'unknown',
      location: loc('en.json', 1),
      status: 'unavailable',
    };
    const target = parsed('unknown', []);
    expect(compareIcuPoundOwnerDrift(input(source, target, [], [])).status).toBe('inconclusive');
  });
});
