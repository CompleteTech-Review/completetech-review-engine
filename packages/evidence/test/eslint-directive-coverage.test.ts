import { describe, expect, it } from 'vitest';
import {
  compareEslintDirectiveCoverage,
  type EslintDirectiveObservation,
  type EslintDirectiveSnapshot,
} from '../src/eslint-directive-coverage.js';
import { NormalizationError } from '../src/sarif.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };
const visible: EslintDirectiveObservation = {
  path: 'src/a.ts',
  ruleId: 'no-alert',
  occurrenceId: 'alert-1',
  state: 'visible',
};
const suppressed: EslintDirectiveObservation = { ...visible, state: 'suppressed' };
const snapshot = (
  observations: readonly EslintDirectiveObservation[],
): EslintDirectiveSnapshot => ({
  provenance,
  platformConfigurationRef: 'platform-v1',
  suppressionInventoryComplete: true,
  observations,
});

describe('ESLint directive coverage', () => {
  it('reports a previously visible diagnostic that is now suppressed', () => {
    expect(
      compareEslintDirectiveCoverage({
        before: snapshot([visible]),
        after: snapshot([suppressed]),
      }),
    ).toMatchObject({
      status: 'compared',
      newlySuppressed: [suppressed],
      unchangedSuppressed: [],
      absent: [],
    });
  });

  it('keeps a corrected visible observation separate from suppression', () => {
    const corrected = { ...visible, occurrenceId: 'alert-corrected' };
    expect(
      compareEslintDirectiveCoverage({ before: snapshot([visible]), after: snapshot([corrected]) }),
    ).toMatchObject({
      status: 'compared',
      newlySuppressed: [],
      unchangedSuppressed: [],
      absent: [visible],
    });
  });

  it('retains unchanged suppression and reports disappeared observations as absent', () => {
    const oldSuppression = { ...visible, occurrenceId: 'old', state: 'suppressed' as const };
    const disappeared = { ...visible, occurrenceId: 'gone' };
    expect(
      compareEslintDirectiveCoverage({
        before: snapshot([oldSuppression, disappeared]),
        after: snapshot([oldSuppression]),
      }),
    ).toMatchObject({ unchangedSuppressed: [oldSuppression], absent: [disappeared] });
  });

  it('does not mix unrelated paths, rules, or caller occurrence identities', () => {
    const unrelated: EslintDirectiveObservation[] = [
      { ...suppressed, path: 'src/b.ts' },
      { ...suppressed, ruleId: 'no-debugger' },
      { ...suppressed, occurrenceId: 'another' },
    ];
    expect(
      compareEslintDirectiveCoverage({ before: snapshot([visible]), after: snapshot(unrelated) }),
    ).toMatchObject({ newlySuppressed: [], unchangedSuppressed: [], absent: [visible] });
  });

  it('is order independent', () => {
    const first = { ...suppressed, occurrenceId: 'first' };
    const second = { ...suppressed, occurrenceId: 'second' };
    const compare = (
      before: readonly EslintDirectiveObservation[],
      after: readonly EslintDirectiveObservation[],
    ) => compareEslintDirectiveCoverage({ before: snapshot(before), after: snapshot(after) });
    expect(compare([second, visible], [suppressed, first])).toEqual(
      compare([visible, second], [first, suppressed]),
    );
  });

  it('refuses incomplete inventories or mismatched tool and platform provenance', () => {
    expect(
      compareEslintDirectiveCoverage({
        before: { ...snapshot([visible]), suppressionInventoryComplete: false },
        after: snapshot([suppressed]),
      }),
    ).toEqual({ status: 'unavailable', reason: 'incomplete_inventory' });
    expect(
      compareEslintDirectiveCoverage({
        before: snapshot([visible]),
        after: { ...snapshot([suppressed]), platformConfigurationRef: 'platform-v2' },
      }),
    ).toEqual({ status: 'unavailable', reason: 'provenance_mismatch' });
    expect(
      compareEslintDirectiveCoverage({
        before: snapshot([visible]),
        after: { ...snapshot([suppressed]), provenance: { ...provenance, toolVersion: '10.1.0' } },
      }),
    ).toEqual({ status: 'unavailable', reason: 'provenance_mismatch' });
  });

  it('rejects ambiguous duplicate identities', () => {
    expect(() =>
      compareEslintDirectiveCoverage({
        before: snapshot([visible, visible]),
        after: snapshot([suppressed]),
      }),
    ).toThrowError(NormalizationError);
  });
});
