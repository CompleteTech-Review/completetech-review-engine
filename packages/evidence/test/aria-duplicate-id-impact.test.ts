import { describe, expect, it } from 'vitest';
import {
  ARIA_DUPLICATE_ID_IMPACT_VERSION,
  detectAriaDuplicateIdImpacts,
  type AriaDuplicateIdDocument,
  type AriaDuplicateIdNode,
} from '../src/aria-duplicate-id-impact.js';
import { ARIA_RELATIONSHIP_TARGETS_VERSION } from '../src/aria-relationship-targets.js';

const node = (path: string, line: number, extra: Omit<AriaDuplicateIdNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaDuplicateIdNode[],
  extra: Partial<Pick<AriaDuplicateIdDocument, 'complete' | 'dynamicContent'>> = {},
): AriaDuplicateIdDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA duplicate ID impact detection', () => {
  it('groups newly ambiguous name and description references by document, tree scope and target', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('checkout', [
            node('src/checkout.tsx', 10, {
              treeScope: 'main',
              sourceId: 'email-input',
              ariaLabelledby: 'field-label',
              ariaDescribedby: 'field-help',
            }),
            node('src/checkout.tsx', 20, {
              treeScope: 'main',
              sourceId: 'confirm-button',
              ariaLabelledby: 'field-label',
            }),
            node('src/checkout.tsx', 2, { treeScope: 'main', id: 'field-label' }),
            node('src/checkout.tsx', 4, { treeScope: 'main', id: 'field-help' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('checkout', [
            {
              location: { path: 'src/checkout-moved.tsx', line: 42, column: 6 },
              treeScope: 'main',
              sourceId: 'email-input',
              ariaLabelledby: 'field-label',
              ariaDescribedby: 'field-help',
            },
            node('src/checkout.tsx', 30, {
              treeScope: 'main',
              sourceId: 'confirm-button',
              ariaLabelledby: 'field-label',
            }),
            node('src/checkout.tsx', 80, { treeScope: 'main', id: 'field-label' }),
            node('src/checkout.tsx', 2, { treeScope: 'main', id: 'field-label' }),
            node('src/checkout.tsx', 4, { treeScope: 'main', id: 'field-help' }),
          ]),
        ],
      },
    });

    expect(report).toEqual({
      validatorVersion: ARIA_DUPLICATE_ID_IMPACT_VERSION,
      relationshipValidatorVersion: ARIA_RELATIONSHIP_TARGETS_VERSION,
      evidenceLevel: 'static_tool',
      status: 'complete',
      skippedDocuments: [],
      impacted: [
        {
          document: 'checkout',
          treeScope: 'main',
          targetId: 'field-label',
          baseTargetLocations: [{ path: 'src/checkout.tsx', line: 2 }],
          headTargetLocations: [
            { path: 'src/checkout.tsx', line: 2 },
            { path: 'src/checkout.tsx', line: 80 },
          ],
          affectedControls: [
            {
              sourceId: 'confirm-button',
              attribute: 'aria-labelledby',
              token: 'field-label',
              baseLocation: { path: 'src/checkout.tsx', line: 20 },
              headLocation: { path: 'src/checkout.tsx', line: 30 },
            },
            {
              sourceId: 'email-input',
              attribute: 'aria-labelledby',
              token: 'field-label',
              baseLocation: { path: 'src/checkout.tsx', line: 10 },
              headLocation: { path: 'src/checkout-moved.tsx', line: 42, column: 6 },
            },
          ],
        },
      ],
    });
  });

  it('preserves both attributes on the same control when the shared target becomes duplicated', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('form', [
            node('src/form.tsx', 5, {
              treeScope: 'root',
              sourceId: 'control-1',
              ariaLabelledby: 'shared-id',
              ariaDescribedby: 'shared-id',
            }),
            node('src/form.tsx', 1, { treeScope: 'root', id: 'shared-id' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('form', [
            node('src/form.tsx', 15, {
              treeScope: 'root',
              sourceId: 'control-1',
              ariaLabelledby: 'shared-id',
              ariaDescribedby: 'shared-id',
            }),
            node('src/form.tsx', 1, { treeScope: 'root', id: 'shared-id' }),
            node('src/form.tsx', 25, { treeScope: 'root', id: 'shared-id' }),
          ]),
        ],
      },
    });

    expect(report.impacted).toHaveLength(1);
    expect(report.impacted[0]?.affectedControls).toEqual([
      {
        sourceId: 'control-1',
        attribute: 'aria-describedby',
        token: 'shared-id',
        baseLocation: { path: 'src/form.tsx', line: 5 },
        headLocation: { path: 'src/form.tsx', line: 15 },
      },
      {
        sourceId: 'control-1',
        attribute: 'aria-labelledby',
        token: 'shared-id',
        baseLocation: { path: 'src/form.tsx', line: 5 },
        headLocation: { path: 'src/form.tsx', line: 15 },
      },
    ]);
  });

  it('deduplicates repeated tokens on the same control and attribute', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('page', [
            node('src/page.tsx', 10, {
              treeScope: 'root',
              sourceId: 'button',
              ariaLabelledby: 'title  title\ntitle',
            }),
            node('src/page.tsx', 1, { treeScope: 'root', id: 'title' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('page', [
            node('src/page.tsx', 10, {
              treeScope: 'root',
              sourceId: 'button',
              ariaLabelledby: 'title title',
            }),
            node('src/page.tsx', 1, { treeScope: 'root', id: 'title' }),
            node('src/page.tsx', 20, { treeScope: 'root', id: 'title' }),
          ]),
        ],
      },
    });

    expect(report.impacted).toHaveLength(1);
    expect(report.impacted[0]?.affectedControls).toEqual([
      {
        sourceId: 'button',
        attribute: 'aria-labelledby',
        token: 'title',
        baseLocation: { path: 'src/page.tsx', line: 10 },
        headLocation: { path: 'src/page.tsx', line: 10 },
      },
    ]);
  });

  it('ignores unrelated duplicate IDs that no retained control previously resolved uniquely', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, { treeScope: 'root', id: 'unused' }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'still-unique',
              ariaLabelledby: 'label',
            }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'label' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('page', [
            node('src/page.tsx', 1, { treeScope: 'root', id: 'unused' }),
            node('src/page.tsx', 4, { treeScope: 'root', id: 'unused' }),
            node('src/page.tsx', 5, { treeScope: 'root', id: 'brand-new-dup' }),
            node('src/page.tsx', 6, { treeScope: 'root', id: 'brand-new-dup' }),
            node('src/page.tsx', 2, {
              treeScope: 'root',
              sourceId: 'still-unique',
              ariaLabelledby: 'label',
            }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'label' }),
          ]),
        ],
      },
    });

    expect(report.status).toBe('complete');
    expect(report.impacted).toEqual([]);
  });

  it('isolates identical IDs across separate tree scopes and documents', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('doc-a', [
            node('src/light.tsx', 10, {
              treeScope: 'light',
              sourceId: 'light-ctrl',
              ariaLabelledby: 'name',
            }),
            node('src/light.tsx', 1, { treeScope: 'light', id: 'name' }),
            node('src/shadow.tsx', 10, {
              treeScope: 'shadow',
              sourceId: 'shadow-ctrl',
              ariaLabelledby: 'name',
            }),
            node('src/shadow.tsx', 1, { treeScope: 'shadow', id: 'name' }),
          ]),
          doc('doc-b', [
            node('src/other.tsx', 10, {
              treeScope: 'light',
              sourceId: 'other-ctrl',
              ariaLabelledby: 'name',
            }),
            node('src/other.tsx', 1, { treeScope: 'light', id: 'name' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('doc-a', [
            node('src/light.tsx', 10, {
              treeScope: 'light',
              sourceId: 'light-ctrl',
              ariaLabelledby: 'name',
            }),
            node('src/light.tsx', 1, { treeScope: 'light', id: 'name' }),
            node('src/shadow.tsx', 10, {
              treeScope: 'shadow',
              sourceId: 'shadow-ctrl',
              ariaLabelledby: 'name',
            }),
            node('src/shadow.tsx', 1, { treeScope: 'shadow', id: 'name' }),
            node('src/shadow.tsx', 20, { treeScope: 'shadow', id: 'name' }),
          ]),
          doc('doc-b', [
            node('src/other.tsx', 10, {
              treeScope: 'light',
              sourceId: 'other-ctrl',
              ariaLabelledby: 'name',
            }),
            node('src/other.tsx', 1, { treeScope: 'light', id: 'name' }),
          ]),
        ],
      },
    });

    expect(report.impacted).toEqual([
      {
        document: 'doc-a',
        treeScope: 'shadow',
        targetId: 'name',
        baseTargetLocations: [{ path: 'src/shadow.tsx', line: 1 }],
        headTargetLocations: [
          { path: 'src/shadow.tsx', line: 1 },
          { path: 'src/shadow.tsx', line: 20 },
        ],
        affectedControls: [
          {
            sourceId: 'shadow-ctrl',
            attribute: 'aria-labelledby',
            token: 'name',
            baseLocation: { path: 'src/shadow.tsx', line: 10 },
            headLocation: { path: 'src/shadow.tsx', line: 10 },
          },
        ],
      },
    ]);
  });

  it('skips documents with dynamic content or incomplete inventories and marks report incomplete', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc(
            'dyn-doc',
            [
              node('src/dyn.tsx', 10, {
                treeScope: 'root',
                sourceId: 'dyn-ctrl',
                ariaLabelledby: 'label',
              }),
              node('src/dyn.tsx', 1, { treeScope: 'root', id: 'label' }),
            ],
            { dynamicContent: true },
          ),
          doc(
            'partial-doc',
            [
              node('src/partial.tsx', 10, {
                treeScope: 'root',
                sourceId: 'partial-ctrl',
                ariaDescribedby: 'hint',
              }),
              node('src/partial.tsx', 1, { treeScope: 'root', id: 'hint' }),
            ],
            { complete: false },
          ),
          doc('clean-doc', [
            node('src/clean.tsx', 10, {
              treeScope: 'root',
              sourceId: 'clean-ctrl',
              ariaDescribedby: 'desc',
            }),
            node('src/clean.tsx', 1, { treeScope: 'root', id: 'desc' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc(
            'dyn-doc',
            [
              node('src/dyn.tsx', 10, {
                treeScope: 'root',
                sourceId: 'dyn-ctrl',
                ariaLabelledby: 'label',
              }),
              node('src/dyn.tsx', 1, { treeScope: 'root', id: 'label' }),
              node('src/dyn.tsx', 2, { treeScope: 'root', id: 'label' }),
            ],
            { dynamicContent: true },
          ),
          doc(
            'partial-doc',
            [
              node('src/partial.tsx', 10, {
                treeScope: 'root',
                sourceId: 'partial-ctrl',
                ariaDescribedby: 'hint',
              }),
              node('src/partial.tsx', 1, { treeScope: 'root', id: 'hint' }),
              node('src/partial.tsx', 2, { treeScope: 'root', id: 'hint' }),
            ],
            { complete: true },
          ),
          doc('clean-doc', [
            node('src/clean.tsx', 10, {
              treeScope: 'root',
              sourceId: 'clean-ctrl',
              ariaDescribedby: 'desc',
            }),
            node('src/clean.tsx', 1, { treeScope: 'root', id: 'desc' }),
            node('src/clean.tsx', 2, { treeScope: 'root', id: 'desc' }),
          ]),
        ],
      },
    });

    expect(report.status).toBe('incomplete');
    expect(report.skippedDocuments).toEqual([
      { document: 'dyn-doc', side: 'base', reason: 'dynamic_content' },
      { document: 'dyn-doc', side: 'head', reason: 'dynamic_content' },
      { document: 'partial-doc', side: 'base', reason: 'incomplete_inventory' },
    ]);
    expect(report.impacted.map((group) => group.document)).toEqual(['clean-doc']);
  });

  it('ignores deleted controls and does not report newly added controls as regressions', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('page', [
            node('src/page.tsx', 10, {
              treeScope: 'root',
              sourceId: 'deleted-ctrl',
              ariaLabelledby: 'heading',
            }),
            node('src/page.tsx', 1, { treeScope: 'root', id: 'heading' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('page', [
            node('src/page.tsx', 12, {
              treeScope: 'root',
              sourceId: 'added-ctrl',
              ariaLabelledby: 'heading',
            }),
            node('src/page.tsx', 1, { treeScope: 'root', id: 'heading' }),
            node('src/page.tsx', 2, { treeScope: 'root', id: 'heading' }),
          ]),
        ],
      },
    });

    expect(report.status).toBe('complete');
    expect(report.impacted).toEqual([]);
  });

  it('ignores repaired ambiguity and pre-existing duplicates', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('page', [
            node('src/page.tsx', 10, {
              treeScope: 'root',
              sourceId: 'repaired-ctrl',
              ariaLabelledby: 'repaired-id',
            }),
            node('src/page.tsx', 11, {
              treeScope: 'root',
              sourceId: 'still-dup-ctrl',
              ariaDescribedby: 'existing-dup',
            }),
            node('src/page.tsx', 1, { treeScope: 'root', id: 'repaired-id' }),
            node('src/page.tsx', 2, { treeScope: 'root', id: 'repaired-id' }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'existing-dup' }),
            node('src/page.tsx', 4, { treeScope: 'root', id: 'existing-dup' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('page', [
            node('src/page.tsx', 10, {
              treeScope: 'root',
              sourceId: 'repaired-ctrl',
              ariaLabelledby: 'repaired-id',
            }),
            node('src/page.tsx', 11, {
              treeScope: 'root',
              sourceId: 'still-dup-ctrl',
              ariaDescribedby: 'existing-dup',
            }),
            node('src/page.tsx', 1, { treeScope: 'root', id: 'repaired-id' }),
            node('src/page.tsx', 3, { treeScope: 'root', id: 'existing-dup' }),
            node('src/page.tsx', 4, { treeScope: 'root', id: 'existing-dup' }),
          ]),
        ],
      },
    });

    expect(report.status).toBe('complete');
    expect(report.impacted).toEqual([]);
  });

  it('ignores controls that changed document or tree scope across revisions', () => {
    const report = detectAriaDuplicateIdImpacts({
      base: {
        documents: [
          doc('page', [
            node('src/page.tsx', 10, {
              treeScope: 'light',
              sourceId: 'moved-ctrl',
              ariaLabelledby: 'heading',
            }),
            node('src/page.tsx', 1, { treeScope: 'light', id: 'heading' }),
          ]),
        ],
      },
      head: {
        documents: [
          doc('page', [
            node('src/page.tsx', 10, {
              treeScope: 'shadow',
              sourceId: 'moved-ctrl',
              ariaLabelledby: 'heading',
            }),
            node('src/page.tsx', 1, { treeScope: 'shadow', id: 'heading' }),
            node('src/page.tsx', 2, { treeScope: 'shadow', id: 'heading' }),
          ]),
        ],
      },
    });

    expect(report.status).toBe('complete');
    expect(report.impacted).toEqual([]);
  });

  it('rejects missing or duplicate sourceId values and invalid normalized inputs', () => {
    expect(() =>
      detectAriaDuplicateIdImpacts({
        base: {
          documents: [
            doc('page', [node('src/a.tsx', 1, { treeScope: 'root', ariaLabelledby: 'title' })]),
          ],
        },
        head: { documents: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectAriaDuplicateIdImpacts({
        base: {
          documents: [
            doc('page', [
              node('src/a.tsx', 1, {
                treeScope: 'root',
                sourceId: 'dup-id',
                ariaDescribedby: 'hint',
              }),
              node('src/a.tsx', 2, {
                treeScope: 'root',
                sourceId: 'dup-id',
                ariaLabelledby: 'title',
              }),
            ]),
          ],
        },
        head: { documents: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectAriaDuplicateIdImpacts({
        base: {
          documents: [
            doc('page', [
              node('../escape.tsx', 1, {
                treeScope: 'root',
                sourceId: 'bad-path',
                ariaLabelledby: 'title',
              }),
            ]),
          ],
        },
        head: { documents: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
