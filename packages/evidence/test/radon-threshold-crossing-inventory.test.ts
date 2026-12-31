import { describe, expect, it } from 'vitest';
import {
  buildRadonThresholdCrossingInventory,
  type RadonIdentifiedObservation,
  type RadonThresholdCrossingInput,
} from '../src/radon-threshold-crossing-inventory.js';

const fn = (
  id: string,
  name: string,
  complexity: number,
  line = 4,
  overrides: Partial<RadonIdentifiedObservation> = {},
): RadonIdentifiedObservation => ({
  id,
  name,
  line,
  column: 2,
  endLine: line + 3,
  endColumn: 1,
  complexity,
  ...overrides,
});

const baseInput = (
  overrides: Partial<RadonThresholdCrossingInput> = {},
): RadonThresholdCrossingInput => ({
  threshold: 5,
  before: {
    radonVersion: '6.0.1',
    reviewedFiles: ['src/a.py', 'src/b.py'],
    reports: [
      { path: 'src/a.py', status: 'measured', observations: [] },
      { path: 'src/b.py', status: 'measured', observations: [] },
    ],
  },
  after: {
    radonVersion: '6.0.1',
    reviewedFiles: ['src/a.py', 'src/b.py'],
    reports: [
      { path: 'src/a.py', status: 'measured', observations: [] },
      { path: 'src/b.py', status: 'measured', observations: [] },
    ],
  },
  ...overrides,
});

describe('buildRadonThresholdCrossingInventory', () => {
  it('exposes opposite crossings hidden by a zero net change and reconciles both inventories', () => {
    const result = buildRadonThresholdCrossingInventory(
      baseInput({
        threshold: 5,
        before: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [
                fn('fn:alpha', 'alpha', 5, 1),
                fn('fn:beta', 'beta', 8, 10),
                fn('fn:steady', 'steady', 9, 20),
                fn('fn:removed', 'removed', 7, 30),
              ],
            },
          ],
        },
        after: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [
                fn('fn:alpha', 'alpha', 6, 1),
                fn('fn:beta', 'beta', 5, 10),
                fn('fn:steady', 'steady', 11, 20),
                fn('fn:added', 'added', 6, 40),
              ],
            },
          ],
        },
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.tool).toEqual({ name: 'radon', version: '6.0.1' });
    expect(result.threshold).toBe(5);
    expect(result.counts).toEqual({
      beforeAboveThreshold: 3,
      afterAboveThreshold: 3,
      netChange: 0,
      retainedAboveThreshold: 1,
      crossedUp: 1,
      crossedDown: 1,
      addedAboveThreshold: 1,
      removedAboveThreshold: 1,
      unresolvedBeforeOnlyAboveThreshold: 0,
      unresolvedAfterOnlyAboveThreshold: 0,
      beforeReconciled: true,
      afterReconciled: true,
    });
    expect(result.crossedUp).toEqual([
      {
        id: 'fn:alpha',
        before: {
          id: 'fn:alpha',
          path: 'src/a.py',
          name: 'alpha',
          line: 1,
          column: 2,
          endLine: 4,
          endColumn: 1,
          complexity: 5,
        },
        after: {
          id: 'fn:alpha',
          path: 'src/a.py',
          name: 'alpha',
          line: 1,
          column: 2,
          endLine: 4,
          endColumn: 1,
          complexity: 6,
        },
        delta: 1,
        movedFile: false,
      },
    ]);
    expect(result.crossedDown).toEqual([
      {
        id: 'fn:beta',
        before: {
          id: 'fn:beta',
          path: 'src/a.py',
          name: 'beta',
          line: 10,
          column: 2,
          endLine: 13,
          endColumn: 1,
          complexity: 8,
        },
        after: {
          id: 'fn:beta',
          path: 'src/a.py',
          name: 'beta',
          line: 10,
          column: 2,
          endLine: 13,
          endColumn: 1,
          complexity: 5,
        },
        delta: -3,
        movedFile: false,
      },
    ]);
    expect(result.addedAboveThreshold).toEqual([
      {
        id: 'fn:added',
        path: 'src/a.py',
        name: 'added',
        line: 40,
        column: 2,
        endLine: 43,
        endColumn: 1,
        complexity: 6,
      },
    ]);
    expect(result.removedAboveThreshold).toEqual([
      {
        id: 'fn:removed',
        path: 'src/a.py',
        name: 'removed',
        line: 30,
        column: 2,
        endLine: 33,
        endColumn: 1,
        complexity: 7,
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/"rank"|"band"/i);
  });

  it('tracks a function moving files as a crossing rather than removal plus addition', () => {
    const result = buildRadonThresholdCrossingInventory(
      baseInput({
        threshold: 5,
        before: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py', 'src/b.py'],
          reports: [
            { path: 'src/a.py', status: 'measured', observations: [fn('fn:move', 'helper', 4, 2)] },
            { path: 'src/b.py', status: 'measured', observations: [] },
          ],
        },
        after: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py', 'src/b.py'],
          reports: [
            { path: 'src/a.py', status: 'measured', observations: [] },
            {
              path: 'src/b.py',
              status: 'measured',
              observations: [fn('fn:move', 'helper', 8, 12, { column: 4, endLine: 25 })],
            },
          ],
        },
      }),
    );

    expect(result.counts).toMatchObject({
      beforeAboveThreshold: 0,
      afterAboveThreshold: 1,
      netChange: 1,
      crossedUp: 1,
      addedAboveThreshold: 0,
      removedAboveThreshold: 0,
      beforeReconciled: true,
      afterReconciled: true,
    });
    expect(result.crossedUp[0]).toMatchObject({
      id: 'fn:move',
      movedFile: true,
      delta: 4,
      before: { path: 'src/a.py', line: 2 },
      after: { path: 'src/b.py', line: 12, column: 4, endLine: 25 },
    });
  });

  it('keeps repeated method names separate using trusted identities', () => {
    const result = buildRadonThresholdCrossingInventory(
      baseInput({
        threshold: 5,
        before: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/service.py'],
          reports: [
            {
              path: 'src/service.py',
              status: 'measured',
              observations: [fn('class:A.run', 'run', 3, 5), fn('class:B.run', 'run', 9, 20)],
            },
          ],
        },
        after: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/service.py'],
          reports: [
            {
              path: 'src/service.py',
              status: 'measured',
              observations: [fn('class:A.run', 'run', 7, 5), fn('class:B.run', 'run', 4, 20)],
            },
          ],
        },
      }),
    );

    expect(result.counts).toMatchObject({
      beforeAboveThreshold: 1,
      afterAboveThreshold: 1,
      netChange: 0,
      crossedUp: 1,
      crossedDown: 1,
      retainedAboveThreshold: 0,
      beforeReconciled: true,
      afterReconciled: true,
    });
    expect(result.crossedUp.map((entry) => entry.id)).toEqual(['class:A.run']);
    expect(result.crossedDown.map((entry) => entry.id)).toEqual(['class:B.run']);
  });

  it('treats exact threshold scores as within threshold', () => {
    const result = buildRadonThresholdCrossingInventory(
      baseInput({
        threshold: 5,
        before: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [
                fn('fn:at', 'at', 5, 1),
                fn('fn:below-to-at', 'below_to_at', 4, 10),
                fn('fn:added-at', 'added_at', 5, 20),
              ],
            },
          ],
        },
        after: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [
                fn('fn:at', 'at', 5, 1),
                fn('fn:below-to-at', 'below_to_at', 5, 10),
                fn('fn:added-new-at', 'added_new_at', 5, 30),
              ],
            },
          ],
        },
      }),
    );

    expect(result.counts).toEqual({
      beforeAboveThreshold: 0,
      afterAboveThreshold: 0,
      netChange: 0,
      retainedAboveThreshold: 0,
      crossedUp: 0,
      crossedDown: 0,
      addedAboveThreshold: 0,
      removedAboveThreshold: 0,
      unresolvedBeforeOnlyAboveThreshold: 0,
      unresolvedAfterOnlyAboveThreshold: 0,
      beforeReconciled: true,
      afterReconciled: true,
    });
  });

  it('separates unmeasured files so parse failures cannot look like improvement', () => {
    const result = buildRadonThresholdCrossingInventory(
      baseInput({
        threshold: 5,
        before: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py', 'src/b.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [fn('fn:unmeasured-after', 'broken_now', 12, 5)],
            },
            {
              path: 'src/b.py',
              status: 'parsing_error',
              error: 'syntax error in base',
            },
          ],
        },
        after: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py', 'src/b.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'parsing_error',
              error: 'syntax error in head',
            },
            {
              path: 'src/b.py',
              status: 'measured',
              observations: [fn('fn:unmeasured-before', 'new_measure', 9, 8)],
            },
          ],
        },
      }),
    );

    expect(result.status).toBe('partial');
    expect(result.unmeasuredFiles).toEqual({
      before: [{ path: 'src/b.py', error: 'syntax error in base' }],
      after: [{ path: 'src/a.py', error: 'syntax error in head' }],
    });
    expect(result.measuredFiles).toEqual({
      before: ['src/a.py'],
      after: ['src/b.py'],
    });
    expect(result.removedAboveThreshold).toEqual([]);
    expect(result.addedAboveThreshold).toEqual([]);
    expect(result.unresolved.beforeOnlyAboveThreshold).toMatchObject([
      { id: 'fn:unmeasured-after', path: 'src/a.py', complexity: 12 },
    ]);
    expect(result.unresolved.afterOnlyAboveThreshold).toMatchObject([
      { id: 'fn:unmeasured-before', path: 'src/b.py', complexity: 9 },
    ]);
    expect(result.counts).toMatchObject({
      beforeAboveThreshold: 1,
      afterAboveThreshold: 1,
      netChange: 0,
      removedAboveThreshold: 0,
      addedAboveThreshold: 0,
      unresolvedBeforeOnlyAboveThreshold: 1,
      unresolvedAfterOnlyAboveThreshold: 1,
      beforeReconciled: true,
      afterReconciled: true,
    });
  });

  it('produces deterministic output regardless of input ordering', () => {
    const first = buildRadonThresholdCrossingInventory(
      baseInput({
        before: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/b.py', 'src/a.py'],
          reports: [
            {
              path: 'src/b.py',
              status: 'measured',
              observations: [fn('fn:2', 'two', 3, 1)],
            },
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [fn('fn:1', 'one', 2, 1)],
            },
          ],
        },
        after: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/b.py', 'src/a.py'],
          reports: [
            {
              path: 'src/b.py',
              status: 'measured',
              observations: [fn('fn:2', 'two', 7, 1)],
            },
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [fn('fn:1', 'one', 8, 1)],
            },
          ],
        },
      }),
    );

    const second = buildRadonThresholdCrossingInventory(
      baseInput({
        before: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py', 'src/b.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [fn('fn:1', 'one', 2, 1)],
            },
            {
              path: 'src/b.py',
              status: 'measured',
              observations: [fn('fn:2', 'two', 3, 1)],
            },
          ],
        },
        after: {
          radonVersion: '6.0.1',
          reviewedFiles: ['src/a.py', 'src/b.py'],
          reports: [
            {
              path: 'src/a.py',
              status: 'measured',
              observations: [fn('fn:1', 'one', 8, 1)],
            },
            {
              path: 'src/b.py',
              status: 'measured',
              observations: [fn('fn:2', 'two', 7, 1)],
            },
          ],
        },
      }),
    );

    expect(first).toEqual(second);
    expect(first.crossedUp.map((entry) => entry.id)).toEqual(['fn:1', 'fn:2']);
    expect(first.measuredFiles.before).toEqual(['src/a.py', 'src/b.py']);
  });

  it('rejects incompatible tool pins', () => {
    expect(() =>
      buildRadonThresholdCrossingInventory(
        baseInput({
          before: {
            radonVersion: '6.0.0',
            reviewedFiles: ['src/a.py'],
            reports: [{ path: 'src/a.py', status: 'measured', observations: [] }],
          },
          after: {
            radonVersion: '6.0.1',
            reviewedFiles: ['src/a.py'],
            reports: [{ path: 'src/a.py', status: 'measured', observations: [] }],
          },
        }),
      ),
    ).toThrow(/incompatible Radon tool versions/);
  });

  it('rejects incomplete pairing, duplicate identities, and invalid inputs', () => {
    // Missing report for reviewed file
    expect(() =>
      buildRadonThresholdCrossingInventory(
        baseInput({
          before: {
            radonVersion: '6.0.1',
            reviewedFiles: ['src/a.py', 'src/b.py'],
            reports: [{ path: 'src/a.py', status: 'measured', observations: [] }],
          },
        }),
      ),
    ).toThrow();

    // Duplicate report path
    expect(() =>
      buildRadonThresholdCrossingInventory(
        baseInput({
          after: {
            radonVersion: '6.0.1',
            reviewedFiles: ['src/a.py', 'src/b.py'],
            reports: [
              { path: 'src/a.py', status: 'measured', observations: [] },
              { path: 'src/a.py', status: 'measured', observations: [] },
            ],
          },
        }),
      ),
    ).toThrow();

    // Unreviewed file path in report
    expect(() =>
      buildRadonThresholdCrossingInventory(
        baseInput({
          after: {
            radonVersion: '6.0.1',
            reviewedFiles: ['src/a.py', 'src/b.py'],
            reports: [
              { path: 'src/a.py', status: 'measured', observations: [] },
              { path: 'src/private.py', status: 'measured', observations: [] },
            ],
          },
        }),
      ),
    ).toThrow();

    // Duplicate identity within a snapshot
    expect(() =>
      buildRadonThresholdCrossingInventory(
        baseInput({
          before: {
            radonVersion: '6.0.1',
            reviewedFiles: ['src/a.py', 'src/b.py'],
            reports: [
              { path: 'src/a.py', status: 'measured', observations: [fn('dup', 'm', 4, 1)] },
              { path: 'src/b.py', status: 'measured', observations: [fn('dup', 'm', 6, 1)] },
            ],
          },
        }),
      ),
    ).toThrow();

    // Invalid threshold and unpinned tool version
    expect(() => buildRadonThresholdCrossingInventory(baseInput({ threshold: -1 }))).toThrow();
    expect(() => buildRadonThresholdCrossingInventory(baseInput({ threshold: 2.5 }))).toThrow();
    expect(() =>
      buildRadonThresholdCrossingInventory(
        baseInput({
          before: {
            radonVersion: 'latest',
            reviewedFiles: ['src/a.py'],
            reports: [{ path: 'src/a.py', status: 'measured', observations: [] }],
          },
        }),
      ),
    ).toThrow();

    // Empty or malformed identity
    expect(() =>
      buildRadonThresholdCrossingInventory(
        baseInput({
          before: {
            radonVersion: '6.0.1',
            reviewedFiles: ['src/a.py', 'src/b.py'],
            reports: [
              { path: 'src/a.py', status: 'measured', observations: [fn(' ', 'm', 6, 1)] },
              { path: 'src/b.py', status: 'measured', observations: [] },
            ],
          },
        }),
      ),
    ).toThrow();
  });
});
