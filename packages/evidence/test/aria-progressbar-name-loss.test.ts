import { describe, expect, it } from 'vitest';
import {
  ARIA_PROGRESSBAR_NAME_LOSS_RULE,
  ARIA_PROGRESSBAR_NAME_LOSS_VERSION,
  evaluateAriaProgressbarNameLoss,
  type AriaProgressbarSnapshot,
  type AriaProgressbarSnapshotElement,
} from '../src/aria-progressbar-name-loss.js';

function element(
  overrides: Partial<AriaProgressbarSnapshotElement> = {},
): AriaProgressbarSnapshotElement {
  return {
    documentId: 'doc-a',
    elementId: 'upload-progress',
    elementKind: 'aria',
    role: 'progressbar',
    visibility: 'exposed',
    nameStatus: 'resolved',
    namingEvidenceSupplied: true,
    location: { path: 'src/upload.tsx', line: 10, column: 4 },
    ...overrides,
  };
}

function snapshot(
  snapshotId: string,
  elements: readonly AriaProgressbarSnapshotElement[],
  complete = true,
): AriaProgressbarSnapshot {
  return { snapshotId, complete, elements };
}

describe('static progressbar accessible name loss', () => {
  it('flags a previously named exposed progressbar that lost its name without axe attribution', () => {
    const before = snapshot('base-1', [element()]);
    const after = snapshot('curr-1', [
      element({
        nameStatus: 'missing',
        location: { path: './src/upload.tsx', line: 14, column: 6, endLine: 14, endColumn: 42 },
      }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.validatorVersion).toBe(ARIA_PROGRESSBAR_NAME_LOSS_VERSION);
    expect(result.rule).toBe(ARIA_PROGRESSBAR_NAME_LOSS_RULE);
    expect(result.rule).not.toBe('button-name');
    expect(JSON.stringify(result)).not.toContain('axe');
    expect(result.evidenceClaims).toEqual({
      conformance: false,
      browserExecuted: false,
      liveExecution: false,
    });
    expect(result.findings).toEqual([
      {
        rule: ARIA_PROGRESSBAR_NAME_LOSS_RULE,
        documentId: 'doc-a',
        elementId: 'upload-progress',
        elementKind: 'aria',
        baselineNameStatus: 'resolved',
        currentNameStatus: 'missing',
        lossReason: 'missing_name',
        missingTargetIds: [],
        labelCount: 0,
        indeterminate: false,
        baselineLocation: { path: 'src/upload.tsx', line: 10, column: 4 },
        currentLocation: {
          path: 'src/upload.tsx',
          line: 14,
          column: 6,
          endLine: 14,
          endColumn: 42,
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('distinguishes a confirmed missing naming target from unresolved input', () => {
    const before = snapshot('base-1', [
      element({ elementId: 'p-missing-target' }),
      element({ elementId: 'p-unresolved-target' }),
    ]);
    const after = snapshot('curr-1', [
      element({
        elementId: 'p-missing-target',
        nameStatus: 'missing',
        nameTargets: [{ source: 'aria-labelledby', status: 'missing', targetId: 'label-b' }],
      }),
      element({
        elementId: 'p-unresolved-target',
        nameStatus: 'missing',
        nameTargets: [{ source: 'aria-labelledby', status: 'unresolved', targetId: 'dyn-label' }],
      }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toHaveLength(2);
    expect(result.findings.find((f) => f.elementId === 'p-missing-target')).toMatchObject({
      lossReason: 'missing_target',
      missingTargetIds: ['label-b'],
      labelCount: 1,
    });
    expect(result.findings.find((f) => f.elementId === 'p-unresolved-target')).toMatchObject({
      lossReason: 'unresolved_input',
      missingTargetIds: [],
      labelCount: 1,
    });
  });

  it('downgrades missing target to unresolved_input when the current snapshot is incomplete', () => {
    const before = snapshot('base-1', [element()]);
    const after = snapshot(
      'curr-1',
      [
        element({
          nameStatus: 'missing',
          nameTargets: [{ source: 'aria-labelledby', status: 'missing', targetId: 'gone' }],
        }),
      ],
      false,
    );

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      lossReason: 'unresolved_input',
      missingTargetIds: ['gone'],
    });
  });

  it('does not substitute numeric value or valueText for the accessible name', () => {
    const before = snapshot('base-1', [element({ value: 50, valueText: '50% complete' })]);
    const after = snapshot('curr-1', [
      element({
        nameStatus: 'missing',
        value: 75,
        valueText: '75% complete',
      }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.lossReason).toBe('missing_name');
  });

  it('flags indeterminate progressbars when they lose their name', () => {
    const before = snapshot('base-1', [element({ indeterminate: true })]);
    const after = snapshot('curr-1', [element({ indeterminate: true, nameStatus: 'missing' })]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.indeterminate).toBe(true);
  });

  it('handles multiple labels cleanly for retained and lost progressbars', () => {
    const before = snapshot('base-1', [
      element({ elementId: 'multi-retained' }),
      element({ elementId: 'multi-lost-mixed' }),
      element({ elementId: 'multi-lost-missing' }),
    ]);
    const after = snapshot('curr-1', [
      element({
        elementId: 'multi-retained',
        nameStatus: 'resolved',
        nameTargets: [
          { source: 'aria-labelledby', status: 'missing', targetId: 'old-label' },
          { source: 'aria-label', status: 'present' },
        ],
      }),
      element({
        elementId: 'multi-lost-mixed',
        nameStatus: 'missing',
        nameTargets: [
          { source: 'aria-labelledby', status: 'missing', targetId: 'lbl-1' },
          { source: 'aria-labelledby', status: 'unresolved', targetId: 'lbl-2' },
        ],
      }),
      element({
        elementId: 'multi-lost-missing',
        nameStatus: 'missing',
        nameTargets: [
          { source: 'aria-labelledby', status: 'missing', targetId: 'lbl-b' },
          { source: 'aria-labelledby', status: 'missing', targetId: 'lbl-a' },
        ],
      }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.retained).toBe(1);
    expect(result.findings).toHaveLength(2);
    expect(result.findings.find((f) => f.elementId === 'multi-lost-missing')).toMatchObject({
      lossReason: 'missing_target',
      missingTargetIds: ['lbl-a', 'lbl-b'],
      labelCount: 2,
    });
    expect(result.findings.find((f) => f.elementId === 'multi-lost-mixed')).toMatchObject({
      lossReason: 'unresolved_input',
      missingTargetIds: ['lbl-1'],
      labelCount: 2,
    });
  });

  it('includes native progress elements only when role and naming evidence are supplied', () => {
    const before = snapshot('base-1', [
      element({ elementId: 'native-complete', elementKind: 'native-progress' }),
      element({
        elementId: 'native-no-role',
        elementKind: 'native-progress',
        role: null,
      }),
      element({
        elementId: 'native-no-name-ev',
        elementKind: 'native-progress',
        namingEvidenceSupplied: false,
      }),
    ]);
    const after = snapshot('curr-1', [
      element({
        elementId: 'native-complete',
        elementKind: 'native-progress',
        nameStatus: 'missing',
      }),
      element({
        elementId: 'native-no-role',
        elementKind: 'native-progress',
        role: null,
        nameStatus: 'missing',
      }),
      element({
        elementId: 'native-no-name-ev',
        elementKind: 'native-progress',
        namingEvidenceSupplied: false,
        nameStatus: 'missing',
      }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      elementId: 'native-complete',
      elementKind: 'native-progress',
    });
    expect(result.inconclusive).toBe(2);
  });

  it('does not flag hidden, removed, or role-changed elements', () => {
    const before = snapshot('base-1', [
      element({ elementId: 'p-hidden' }),
      element({ elementId: 'p-removed' }),
      element({ elementId: 'p-role-changed' }),
      element({ elementId: 'p-previously-hidden', visibility: 'hidden' }),
      element({ elementId: 'p-previously-unnamed', nameStatus: 'missing' }),
    ]);
    const after = snapshot('curr-1', [
      element({ elementId: 'p-hidden', visibility: 'hidden', nameStatus: 'missing' }),
      element({ elementId: 'p-role-changed', role: 'status', nameStatus: 'missing' }),
      element({ elementId: 'p-previously-hidden', visibility: 'exposed', nameStatus: 'missing' }),
      element({ elementId: 'p-previously-unnamed', nameStatus: 'missing' }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toEqual([]);
    expect(result.hidden).toBe(1);
    expect(result.removed).toBe(1);
    expect(result.roleChanged).toBe(1);
    expect(result.inconclusive).toBe(0);
  });

  it('counts absent elements in an incomplete current snapshot as inconclusive', () => {
    const before = snapshot('base-1', [element()]);
    const after = snapshot('curr-1', [], false);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toEqual([]);
    expect(result.removed).toBe(0);
    expect(result.inconclusive).toBe(1);
  });

  it('keeps identical element IDs in different documents separate', () => {
    const before = snapshot('base-1', [
      element({ documentId: 'doc-1', elementId: 'sync-bar' }),
      element({ documentId: 'doc-2', elementId: 'sync-bar' }),
    ]);
    const after = snapshot('curr-1', [
      element({ documentId: 'doc-1', elementId: 'sync-bar', nameStatus: 'resolved' }),
      element({ documentId: 'doc-2', elementId: 'sync-bar', nameStatus: 'missing' }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.retained).toBe(1);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.documentId).toBe('doc-2');
    expect(result.findings[0]?.elementId).toBe('sync-bar');
  });

  it('produces identical sorted results when snapshot rows are reordered', () => {
    const a = element({ documentId: 'doc-1', elementId: 'alpha' });
    const b = element({ documentId: 'doc-1', elementId: 'beta' });
    const c = element({ documentId: 'doc-2', elementId: 'alpha' });

    const r1 = evaluateAriaProgressbarNameLoss(
      snapshot('base-1', [a, b, c]),
      snapshot('curr-1', [
        { ...a, nameStatus: 'missing' },
        { ...b, nameStatus: 'missing' },
        { ...c, nameStatus: 'missing' },
      ]),
    );
    const r2 = evaluateAriaProgressbarNameLoss(
      snapshot('base-1', [c, a, b]),
      snapshot('curr-1', [
        { ...b, nameStatus: 'missing' },
        { ...c, nameStatus: 'missing' },
        { ...a, nameStatus: 'missing' },
      ]),
    );

    expect(r1).toEqual(r2);
    expect(r1.findings.map((f) => `${f.documentId}#${f.elementId}`)).toEqual([
      'doc-1#alpha',
      'doc-1#beta',
      'doc-2#alpha',
    ]);
  });

  it('counts incomplete or non-definitive statuses as inconclusive', () => {
    const before = snapshot('base-1', [
      element({ elementId: 'p-indet' }),
      element({ elementId: 'p-unavail' }),
      element({ elementId: 'p-unsupp' }),
      element({ elementId: 'p-vis-unk' }),
      element({ elementId: 'p-role-null' }),
      element({ elementId: 'p-no-ev' }),
      element({ elementId: 'p-base-indet', nameStatus: 'indeterminate' }),
    ]);
    const after = snapshot('curr-1', [
      element({ elementId: 'p-indet', nameStatus: 'indeterminate' }),
      element({ elementId: 'p-unavail', nameStatus: 'unavailable' }),
      element({ elementId: 'p-unsupp', nameStatus: 'unsupported' }),
      element({ elementId: 'p-vis-unk', visibility: 'unknown', nameStatus: 'missing' }),
      element({ elementId: 'p-role-null', role: null, nameStatus: 'missing' }),
      element({ elementId: 'p-no-ev', namingEvidenceSupplied: false, nameStatus: 'missing' }),
      element({ elementId: 'p-base-indet', nameStatus: 'missing' }),
    ]);

    const result = evaluateAriaProgressbarNameLoss(before, after);
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toBe(7);
  });

  it('rejects duplicate element identities and invalid normalized inputs', () => {
    const dup = snapshot('base-1', [element(), element()]);
    expect(() => evaluateAriaProgressbarNameLoss(dup, snapshot('curr-1', []))).toThrow(
      'invalid normalized input',
    );

    const badPath = snapshot('base-1', [element({ location: { path: '../secret.tsx', line: 1 } })]);
    expect(() => evaluateAriaProgressbarNameLoss(badPath, snapshot('curr-1', []))).toThrow(
      'invalid normalized input',
    );

    const badLine = snapshot('base-1', [element({ location: { path: 'src/a.tsx', line: 0 } })]);
    expect(() => evaluateAriaProgressbarNameLoss(badLine, snapshot('curr-1', []))).toThrow(
      'invalid normalized input',
    );

    const badStatus = snapshot('base-1', [
      element({ nameStatus: 'unknown' as unknown as AriaProgressbarSnapshotElement['nameStatus'] }),
    ]);
    expect(() => evaluateAriaProgressbarNameLoss(badStatus, snapshot('curr-1', []))).toThrow(
      'invalid normalized input',
    );
  });
});
