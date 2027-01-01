import { describe, expect, it } from 'vitest';
import {
  BROWSER_PREFIX_REQUIREMENTS_VERSION,
  checkBrowserPrefixRequirements,
} from '../src/browser-prefix-requirements.js';

const source = { repository: 'repo', revision: 'head-1', path: 'src/site.css', line: 8 };
const target = { browser: 'alpha', version: '12' };
const baseGroup = {
  source,
  scope: '.card',
  declarations: [{ property: 'appearance', value: 'none' }],
};
const table = {
  revision: 'support-7',
  entries: [
    {
      ...target,
      property: 'appearance',
      requirement: 'required',
      requiredVariant: '-webkit-appearance',
    },
  ],
};
const run = (value: unknown) => checkBrowserPrefixRequirements(value as never);

describe('browser prefix requirements', () => {
  it('finds a missing explicit variant and accepts an exact prefixed pair in the same group', () => {
    const missing = run({ groups: [baseGroup], targets: [target], table });
    expect(missing.diagnostics).toEqual([
      expect.objectContaining({
        property: 'appearance',
        value: 'none',
        requiredVariant: '-webkit-appearance',
        status: 'missing-variant',
        reason: 'required-variant-absent',
        scope: '.card',
        source,
      }),
    ]);
    const paired = run({
      groups: [
        {
          ...baseGroup,
          declarations: [
            ...baseGroup.declarations,
            { property: '-webkit-appearance', value: 'none' },
          ],
        },
      ],
      targets: [target],
      table,
    });
    expect(paired.diagnostics[0]).toMatchObject({
      status: 'satisfied',
      reason: 'matching-variant-present',
    });
    expect(paired.provenance).toEqual({
      validatorVersion: BROWSER_PREFIX_REQUIREMENTS_VERSION,
      tableRevision: 'support-7',
      evidenceLevel: 'static_tool',
    });
  });

  it('does not pair across scopes or different exact values', () => {
    const otherScope = {
      ...baseGroup,
      scope: '.other',
      declarations: [{ property: '-webkit-appearance', value: 'none' }],
    };
    const differentValue = {
      ...baseGroup,
      declarations: [...baseGroup.declarations, { property: '-webkit-appearance', value: 'auto' }],
    };
    for (const group of [otherScope, differentValue]) {
      expect(
        run({ groups: [baseGroup, group], targets: [target], table }).diagnostics[0],
      ).toMatchObject({ status: 'missing-variant' });
    }
  });

  it('ignores unrelated targets and keeps partial, conditional, unknown and missing revisions inconclusive', () => {
    const unrelated = { browser: 'beta', version: '4' };
    expect(run({ groups: [baseGroup], targets: [unrelated], table }).diagnostics[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-entry',
      target: unrelated,
    });
    for (const entry of [
      { ...table.entries[0], requirement: 'partial', requiredVariant: undefined },
      { ...table.entries[0], requirement: 'conditional', requiredVariant: undefined },
      { ...table.entries[0], requirement: 'unknown' },
      { ...table.entries[0], requirement: 'required', requiredVariant: undefined },
    ]) {
      expect(
        run({ groups: [baseGroup], targets: [target], table: { revision: 'r', entries: [entry] } })
          .diagnostics[0],
      ).toMatchObject({ status: 'unknown', reason: 'inconclusive-support' });
    }
    expect(
      run({ groups: [baseGroup], targets: [target], table: { entries: table.entries } })
        .diagnostics[0],
    ).toMatchObject({ status: 'unknown', reason: 'missing-table-revision' });
  });

  it('uses an explicitly named variant even when support is partial or conditional', () => {
    for (const requirement of ['partial', 'conditional'] as const) {
      expect(
        run({
          groups: [baseGroup],
          targets: [target],
          table: { revision: 'r', entries: [{ ...table.entries[0], requirement }] },
        }).diagnostics[0],
      ).toMatchObject({
        status: 'missing-variant',
        reason: 'required-variant-absent',
        requiredVariant: '-webkit-appearance',
      });
    }
  });

  it('treats contradictory matching table entries as inconclusive', () => {
    expect(
      run({
        groups: [baseGroup],
        targets: [target],
        table: {
          revision: 'r',
          entries: [table.entries[0], { ...table.entries[0], requiredVariant: '-moz-appearance' }],
        },
      }).diagnostics[0],
    ).toMatchObject({ status: 'unknown', reason: 'conflicting-entries' });
  });
});
