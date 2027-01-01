import { describe, expect, it } from 'vitest';
import {
  ARIA_DESCRIPTION_PRECEDENCE_RULE,
  ARIA_DESCRIPTION_PRECEDENCE_VERSION,
  evaluateAriaDescriptionPrecedence,
  type AriaDescriptionDocument,
  type AriaDescriptionNode,
} from '../src/aria-description-precedence.js';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';

const provenance: AriaExecutionProvenance = {
  status: 'executed',
  tool: 'ctr-aria-static',
  toolVersion: '1.0.0',
};

const mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] } = {
  version: '2026.01',
  rules: [
    {
      tool: 'ctr-aria-static',
      toolVersion: '1.0.0',
      rule: ARIA_DESCRIPTION_PRECEDENCE_RULE,
      findingType: 'aria',
      wcag: ['4.1.2'],
    },
  ],
};

const node = (
  elementId: string,
  path: string,
  line: number,
  extra: Omit<AriaDescriptionNode, 'elementId' | 'location'>,
): AriaDescriptionNode => ({
  elementId,
  location: { path, line },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaDescriptionNode[],
  extra: Partial<Pick<AriaDescriptionDocument, 'complete' | 'dynamicContent'>> = {},
): AriaDescriptionDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

const changedAt = (path: string, line: number): readonly ChangedFile[] => [
  { path, lines: [{ start: line, end: line }] },
];

describe('aria-description precedence evaluation', () => {
  it('detects a newly resolvable aria-describedby shadowing a nonempty explicit aria-description', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('page', [
            node('submit-btn', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
            node('help-el', 'src/form.tsx', 12, { treeScope: 'main', id: 'help' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('submit-btn', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'help',
              ariaDescribedbyComparison: 'different',
            }),
            node('help-el', 'src/form.tsx', 12, { treeScope: 'main', id: 'help' }),
          ]),
        ],
      },
      changedFiles: changedAt('src/form.tsx', 10),
    });

    expect(result.validatorVersion).toBe(ARIA_DESCRIPTION_PRECEDENCE_VERSION);
    expect(result.mappingVersion).toBe('2026.01');
    expect(result.diagnostics).toEqual([
      {
        rule: ARIA_DESCRIPTION_PRECEDENCE_RULE,
        location: { path: 'src/form.tsx', line: 10 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['4.1.2'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(result.results).toEqual([
      {
        document: 'page',
        treeScope: 'main',
        elementId: 'submit-btn',
        location: { path: 'src/form.tsx', line: 10 },
        status: 'shadowed',
        referenceStatus: 'resolved',
        tokenCount: 1,
        resolvedTokenCount: 1,
      },
    ]);
    expect(result.uncertain).toBe(0);
    expect(result.unchanged).toBe(0);
  });

  it('does not retain raw description text even if passed on input objects', () => {
    const secretDescription = 'SENSITIVE_DESCRIPTION_TEXT_DO_NOT_RETAIN';
    const secretReplacement = 'SENSITIVE_REPLACEMENT_TEXT_DO_NOT_RETAIN';
    const beforeNode = {
      ...node('field', 'src/form.tsx', 5, {
        treeScope: 'main',
        ariaDescription: { nonempty: true },
      }),
      ariaDescriptionText: secretDescription,
    } as AriaDescriptionNode;
    const afterNode = {
      ...node('field', 'src/form.tsx', 5, {
        treeScope: 'main',
        ariaDescription: { nonempty: true },
        ariaDescribedby: 'hint',
        ariaDescribedbyComparison: 'different',
      }),
      ariaDescriptionText: secretDescription,
      resolvedDescriptionText: secretReplacement,
    } as AriaDescriptionNode;

    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: { documents: [doc('page', [beforeNode])] },
      after: {
        documents: [
          doc('page', [
            afterNode,
            node('hint-el', 'src/form.tsx', 6, { treeScope: 'main', id: 'hint' }),
          ]),
        ],
      },
      changedFiles: changedAt('src/form.tsx', 5),
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretDescription);
    expect(serialized).not.toContain(secretReplacement);
    expect(result.diagnostics).toHaveLength(1);
  });

  it('supports multiple ASCII-whitespace-separated tokens when all resolve', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('page', [
            node('input', 'src/form.tsx', 8, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('input', 'src/form.tsx', 8, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'hint\tdetail\nextra',
              ariaDescribedbyComparison: 'different',
            }),
            node('h', 'src/form.tsx', 1, { treeScope: 'main', id: 'hint' }),
            node('d', 'src/form.tsx', 2, { treeScope: 'main', id: 'detail' }),
            node('e', 'src/form.tsx', 3, { treeScope: 'main', id: 'extra' }),
          ]),
        ],
      },
      changedFiles: changedAt('src/form.tsx', 8),
    });

    expect(result.diagnostics).toHaveLength(1);
    expect(result.results[0]).toMatchObject({
      status: 'shadowed',
      referenceStatus: 'resolved',
      tokenCount: 3,
      resolvedTokenCount: 3,
    });
  });

  it('treats partially resolved multiple tokens as uncertain', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('page', [
            node('input', 'src/form.tsx', 8, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('input', 'src/form.tsx', 8, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'hint missing-id',
              ariaDescribedbyComparison: 'different',
            }),
            node('h', 'src/form.tsx', 1, { treeScope: 'main', id: 'hint' }),
          ]),
        ],
      },
      changedFiles: changedAt('src/form.tsx', 8),
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.uncertain).toBe(1);
    expect(result.results[0]).toMatchObject({
      status: 'uncertain',
      referenceStatus: 'partial',
      tokenCount: 2,
      resolvedTokenCount: 1,
      reason: 'partial_reference',
    });
  });

  it('does not flag equivalent replacement text or empty descriptions', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('page', [
            node('eq', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
            node('empty-orig', 'src/form.tsx', 20, {
              treeScope: 'main',
              ariaDescription: { nonempty: false },
            }),
            node('empty-repl', 'src/form.tsx', 30, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('eq', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'help',
              ariaDescribedbyComparison: 'equivalent',
            }),
            node('empty-orig', 'src/form.tsx', 20, {
              treeScope: 'main',
              ariaDescription: { nonempty: false },
              ariaDescribedby: 'help',
              ariaDescribedbyComparison: 'different',
            }),
            node('empty-repl', 'src/form.tsx', 30, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'help',
              ariaDescribedbyComparison: 'empty',
            }),
            node('help-el', 'src/form.tsx', 40, { treeScope: 'main', id: 'help' }),
          ]),
        ],
      },
      changedFiles: [
        {
          path: 'src/form.tsx',
          lines: [
            { start: 10, end: 10 },
            { start: 20, end: 20 },
            { start: 30, end: 30 },
          ],
        },
      ],
    });

    expect(result.diagnostics).toEqual([]);
    expect(
      result.results.map(({ elementId, status, reason }) => [elementId, status, reason]),
    ).toEqual([
      ['eq', 'equivalent', 'replacement_equivalent'],
      ['empty-orig', 'empty', 'original_empty'],
      ['empty-repl', 'empty', 'replacement_empty'],
    ]);
  });

  it('distinguishes removal of aria-description from precedence changes', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('page', [
            node('removed-only', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
            node('replaced', 'src/form.tsx', 20, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('removed-only', 'src/form.tsx', 10, { treeScope: 'main' }),
            node('replaced', 'src/form.tsx', 20, {
              treeScope: 'main',
              ariaDescribedby: 'help',
              ariaDescribedbyComparison: 'different',
            }),
            node('help-el', 'src/form.tsx', 30, { treeScope: 'main', id: 'help' }),
          ]),
        ],
      },
      changedFiles: [
        {
          path: 'src/form.tsx',
          lines: [
            { start: 10, end: 10 },
            { start: 20, end: 20 },
          ],
        },
      ],
    });

    expect(result.diagnostics).toEqual([]);
    expect(
      result.results.map(({ elementId, status, reason }) => [elementId, status, reason]),
    ).toEqual([
      ['removed-only', 'removed', 'description_removed'],
      ['replaced', 'removed', 'description_removed'],
    ]);
  });

  it('isolates tree scopes and documents and marks unresolved or duplicate IDs uncertain', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('one', [
            node('cross-scope', 'src/a.tsx', 10, {
              treeScope: 'shadow',
              ariaDescription: { nonempty: true },
            }),
            node('dup-target', 'src/a.tsx', 20, {
              treeScope: 'root',
              ariaDescription: { nonempty: true },
            }),
          ]),
          doc('two', [
            node('other-doc', 'src/b.tsx', 10, {
              treeScope: 'root',
              ariaDescription: { nonempty: true },
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('one', [
            node('cross-scope', 'src/a.tsx', 10, {
              treeScope: 'shadow',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'outside',
              ariaDescribedbyComparison: 'different',
            }),
            node('outside-el', 'src/a.tsx', 11, { treeScope: 'document', id: 'outside' }),
            node('dup-target', 'src/a.tsx', 20, {
              treeScope: 'root',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'shared',
              ariaDescribedbyComparison: 'different',
            }),
            node('s1', 'src/a.tsx', 21, { treeScope: 'root', id: 'shared' }),
            node('s2', 'src/a.tsx', 22, { treeScope: 'root', id: 'shared' }),
          ]),
          doc('two', [
            node('other-doc', 'src/b.tsx', 10, {
              treeScope: 'root',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'outside',
              ariaDescribedbyComparison: 'different',
            }),
          ]),
        ],
      },
      changedFiles: [
        {
          path: 'src/a.tsx',
          lines: [
            { start: 10, end: 10 },
            { start: 20, end: 20 },
          ],
        },
        { path: 'src/b.tsx', lines: [{ start: 10, end: 10 }] },
      ],
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.uncertain).toBe(3);
    expect(
      result.results.map(({ document: d, elementId, referenceStatus, reason }) => [
        d,
        elementId,
        referenceStatus,
        reason,
      ]),
    ).toEqual([
      ['one', 'cross-scope', 'missing', 'unresolved_reference'],
      ['one', 'dup-target', 'duplicate', 'duplicate_reference'],
      ['two', 'other-doc', 'missing', 'unresolved_reference'],
    ]);
  });

  it('treats dynamic, incomplete, or missing-comparison cases as uncertain', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('dyn', [
            node('n1', 'src/d.tsx', 5, { treeScope: 'root', ariaDescription: { nonempty: true } }),
          ]),
          doc('inc', [
            node('n2', 'src/i.tsx', 5, { treeScope: 'root', ariaDescription: { nonempty: true } }),
          ]),
          doc('no-cmp', [
            node('n3', 'src/c.tsx', 5, { treeScope: 'root', ariaDescription: { nonempty: true } }),
          ]),
        ],
      },
      after: {
        documents: [
          doc(
            'dyn',
            [
              node('n1', 'src/d.tsx', 5, {
                treeScope: 'root',
                ariaDescription: { nonempty: true },
                ariaDescribedby: 'h',
                ariaDescribedbyComparison: 'different',
              }),
              node('h1', 'src/d.tsx', 6, { treeScope: 'root', id: 'h' }),
            ],
            { dynamicContent: true },
          ),
          doc(
            'inc',
            [
              node('n2', 'src/i.tsx', 5, {
                treeScope: 'root',
                ariaDescription: { nonempty: true },
                ariaDescribedby: 'h',
                ariaDescribedbyComparison: 'different',
              }),
              node('h2', 'src/i.tsx', 6, { treeScope: 'root', id: 'h' }),
            ],
            { complete: false },
          ),
          doc('no-cmp', [
            node('n3', 'src/c.tsx', 5, {
              treeScope: 'root',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'h',
            }),
            node('h3', 'src/c.tsx', 6, { treeScope: 'root', id: 'h' }),
          ]),
        ],
      },
      changedFiles: [
        { path: 'src/d.tsx', lines: [{ start: 5, end: 5 }] },
        { path: 'src/i.tsx', lines: [{ start: 5, end: 5 }] },
        { path: 'src/c.tsx', lines: [{ start: 5, end: 5 }] },
      ],
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.uncertain).toBe(3);
    expect(result.results.map(({ elementId, reason }) => [elementId, reason])).toEqual([
      ['n1', 'dynamic_document'],
      ['n2', 'incomplete_document'],
      ['n3', 'missing_comparison_evidence'],
    ]);
  });

  it('excludes a valid reference added outside the changed set', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('page', [
            node('field', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('field', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'help',
              ariaDescribedbyComparison: 'different',
            }),
            node('help-el', 'src/form.tsx', 12, { treeScope: 'main', id: 'help' }),
          ]),
        ],
      },
      changedFiles: changedAt('src/form.tsx', 20),
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.unchanged).toBe(1);
    expect(result.results[0]).toMatchObject({
      status: 'unchanged',
      referenceStatus: 'resolved',
      reason: 'outside_changed_lines',
    });
  });

  it('does not flag an element that was already shadowed before the change', () => {
    const result = evaluateAriaDescriptionPrecedence({
      provenance,
      mappings,
      before: {
        documents: [
          doc('page', [
            node('field', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'old-help',
            }),
            node('old-help-el', 'src/form.tsx', 11, { treeScope: 'main', id: 'old-help' }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('page', [
            node('field', 'src/form.tsx', 10, {
              treeScope: 'main',
              ariaDescription: { nonempty: true },
              ariaDescribedby: 'new-help',
              ariaDescribedbyComparison: 'different',
            }),
            node('new-help-el', 'src/form.tsx', 12, { treeScope: 'main', id: 'new-help' }),
          ]),
        ],
      },
      changedFiles: changedAt('src/form.tsx', 10),
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.unchanged).toBe(1);
    expect(result.results[0]).toMatchObject({
      status: 'unchanged',
      reason: 'already_shadowed',
    });
  });

  it('rejects duplicate element identities, duplicate documents, and control characters', () => {
    expect(() =>
      evaluateAriaDescriptionPrecedence({
        provenance,
        mappings,
        before: {
          documents: [
            doc('dup', [node('a', 'src/a.tsx', 1, { treeScope: 'root' })]),
            doc('dup', []),
          ],
        },
        after: { documents: [] },
        changedFiles: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      evaluateAriaDescriptionPrecedence({
        provenance,
        mappings,
        before: {
          documents: [
            doc('one', [
              node('same', 'src/a.tsx', 1, { treeScope: 'root' }),
              node('same', 'src/a.tsx', 2, { treeScope: 'root' }),
            ]),
          ],
        },
        after: { documents: [] },
        changedFiles: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      evaluateAriaDescriptionPrecedence({
        provenance,
        mappings,
        before: { documents: [] },
        after: {
          documents: [
            doc('one', [
              node('bad', 'src/a.tsx', 1, {
                treeScope: 'root',
                ariaDescribedby: 'a\u0001b',
              }),
            ]),
          ],
        },
        changedFiles: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
