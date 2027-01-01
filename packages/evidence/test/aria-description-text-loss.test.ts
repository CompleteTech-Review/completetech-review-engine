import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ARIA_DESCRIPTION_MAX_DOCUMENTS,
  ARIA_DESCRIPTION_MAX_ELEMENTS,
  ARIA_DESCRIPTION_MAX_REFERENCES_PER_ELEMENT,
  ARIA_DESCRIPTION_MAX_TARGETS,
  ARIA_DESCRIPTION_MAX_TEXT_LENGTH,
  ARIA_DESCRIPTION_MAX_TOTAL_TEXT_CHARS,
  ARIA_DESCRIPTION_TEXT_LOSS_RULE,
  ARIA_DESCRIPTION_TEXT_LOSS_VERSION,
  DEFAULT_ARIA_DESCRIPTION_SOURCE_PRECEDENCE,
  compareAriaDescriptionTextLoss,
  type AriaDescriptionDocument,
  type AriaDescriptionElement,
  type AriaDescriptionSnapshot,
  type AriaDescriptionSourceKind,
  type AriaDescriptionTarget,
  type AriaDescriptionTextLossFinding,
  type AriaDescriptionTextLossInput,
  type AriaDescriptionTextLossUnknown,
} from '../src/aria-description-text-loss.js';
import { inspectAriaRelationshipTargets } from '../src/aria-relationship-targets.js';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';

interface CorpusCase {
  readonly id: string;
  readonly label: 'defect' | 'clean' | 'unknown';
  readonly sourcePrecedence?: readonly AriaDescriptionSourceKind[];
  readonly before: AriaDescriptionSnapshot;
  readonly after: AriaDescriptionSnapshot;
  readonly expectedWitnesses: readonly AriaDescriptionTextLossFinding[];
  readonly expectedUnknowns: readonly AriaDescriptionTextLossUnknown[];
}

interface Corpus {
  readonly version: number;
  readonly provenance: AriaExecutionProvenance;
  readonly mappings: {
    readonly version: string;
    readonly rules: readonly AriaRuleMapping[];
  };
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/aria-description-text-loss-v1/corpus.json',
    import.meta.url,
  ),
);

const requiredCaseIds = [
  'retained-target-cleared-to-whitespace',
  'multiple-targets-all-emptied',
  'hidden-effective-target-emptied',
  'precedence-excluded-fallback-still-defect',
  'document-and-scope-isolation-mixed',
  'whitespace-only-reformat-clean',
  'multiple-targets-surviving-contributor-clean',
  'valid-fallback-descriptions-clean',
  'hidden-effective-target-retained-clean',
  'duplicate-target-ids-unknown',
  'incomplete-source-resolution-unknown',
] as const;

const defaultProvenance: AriaExecutionProvenance = {
  status: 'executed',
  tool: 'accessfirst-static-aria',
  toolVersion: '1.0.0',
};

const defaultMappings = {
  version: '1.0.0',
  rules: [
    {
      tool: 'accessfirst-static-aria',
      toolVersion: '1.0.0',
      rule: ARIA_DESCRIPTION_TEXT_LOSS_RULE,
      findingType: 'aria' as const,
      wcag: ['1.3.1'],
    },
  ],
};

function makeDoc(
  id: string,
  elements: readonly AriaDescriptionElement[],
  targets: readonly AriaDescriptionTarget[],
  extra: Partial<Pick<AriaDescriptionDocument, 'complete' | 'dynamicContent'>> = {},
): AriaDescriptionDocument {
  return {
    id,
    complete: extra.complete ?? true,
    dynamicContent: extra.dynamicContent ?? false,
    elements,
    targets,
  };
}

function makeInput(
  before: AriaDescriptionSnapshot,
  after: AriaDescriptionSnapshot,
  overrides: Partial<AriaDescriptionTextLossInput> = {},
): AriaDescriptionTextLossInput {
  return {
    provenance: overrides.provenance ?? defaultProvenance,
    mappings: overrides.mappings ?? defaultMappings,
    ...(overrides.sourcePrecedence === undefined
      ? {}
      : { sourcePrecedence: overrides.sourcePrecedence }),
    before,
    after,
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function scoreExactWitnesses<T>(actual: readonly T[], expected: readonly T[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((candidate) => canonical(candidate) === canonical(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length > 0 ? truePositives / actual.length : null,
    recall: expected.length > 0 ? truePositives / expected.length : null,
  };
}

function collectInputStrings(snapshot: AriaDescriptionSnapshot): string[] {
  const strings: string[] = [];
  for (const doc of snapshot.documents) {
    for (const target of doc.targets) {
      if (target.resolution === 'resolved' && target.text.trim().length > 0) {
        strings.push(target.text.trim());
      }
    }
    for (const element of doc.elements) {
      for (const fallback of element.fallbackSources ?? []) {
        if (fallback.resolution === 'resolved' && fallback.text.trim().length > 0) {
          strings.push(fallback.text.trim());
        }
      }
    }
  }
  return strings;
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('AccessFirst ARIA description text loss comparator', () => {
  it('reports retained target text loss with mapped static_tool evidence while reference checks pass and never copies description strings', () => {
    const secretMarker = 'SENSITIVE_DESCRIPTION_TEXT_DO_NOT_COPY';
    const fallbackMarker = 'SENSITIVE_FALLBACK_TEXT_DO_NOT_COPY';
    const before: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          'checkout',
          [
            {
              elementId: 'cvc-input',
              treeScope: 'main',
              location: { path: 'src/checkout/Cvc.tsx', line: 10, column: 3 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['cvc-help', 'cvc-empty'] },
            },
            {
              elementId: 'postal-input',
              treeScope: 'main',
              location: { path: 'src/checkout/Cvc.tsx', line: 30, column: 3 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['cvc-help'] },
              fallbackSources: [
                { source: 'aria-description', resolution: 'resolved', text: fallbackMarker },
              ],
            },
          ],
          [
            {
              id: 'cvc-help',
              treeScope: 'main',
              location: { path: 'src/checkout/Cvc.tsx', line: 18, column: 5 },
              resolution: 'resolved',
              text: secretMarker,
            },
            {
              id: 'cvc-empty',
              treeScope: 'main',
              location: { path: 'src/checkout/Cvc.tsx', line: 19, column: 5 },
              resolution: 'resolved',
              text: '   ',
            },
          ],
        ),
      ],
    };
    const after: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          'checkout',
          [
            {
              elementId: 'cvc-input',
              treeScope: 'main',
              location: { path: 'src/checkout/Cvc.tsx', line: 12, column: 3 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['cvc-help', 'cvc-empty'] },
              fallbackSources: [{ source: 'aria-description', resolution: 'resolved', text: '  ' }],
            },
            {
              elementId: 'postal-input',
              treeScope: 'main',
              location: { path: 'src/checkout/Cvc.tsx', line: 32, column: 3 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['cvc-help'] },
              fallbackSources: [
                { source: 'aria-description', resolution: 'resolved', text: fallbackMarker },
              ],
            },
          ],
          [
            {
              id: 'cvc-help',
              treeScope: 'main',
              location: { path: 'src/checkout/Hints.tsx', line: 4, column: 2 },
              resolution: 'resolved',
              text: ' \t\n\r\f\u00A0 ',
            },
            {
              id: 'cvc-empty',
              treeScope: 'main',
              location: { path: 'src/checkout/Cvc.tsx', line: 21, column: 5 },
              resolution: 'resolved',
              text: '',
            },
          ],
        ),
      ],
    };

    const existingRefCheck = inspectAriaRelationshipTargets({
      documents: [
        {
          id: 'checkout',
          complete: true,
          dynamicContent: false,
          nodes: [
            {
              location: { path: 'src/checkout/Cvc.tsx', line: 12, column: 3 },
              treeScope: 'main',
              ariaDescribedby: 'cvc-help cvc-empty',
            },
            {
              location: { path: 'src/checkout/Hints.tsx', line: 4, column: 2 },
              treeScope: 'main',
              id: 'cvc-help',
            },
            {
              location: { path: 'src/checkout/Cvc.tsx', line: 21, column: 5 },
              treeScope: 'main',
              id: 'cvc-empty',
            },
          ],
        },
      ],
    });
    expect(existingRefCheck.observations).toEqual([]);
    expect(existingRefCheck.results.every((entry) => entry.status === 'resolved')).toBe(true);

    const report = compareAriaDescriptionTextLoss(makeInput(before, after));
    expect(report.validatorVersion).toBe(ARIA_DESCRIPTION_TEXT_LOSS_VERSION);
    expect(report.rule).toBe(ARIA_DESCRIPTION_TEXT_LOSS_RULE);
    expect(report.mappingVersion).toBe('1.0.0');
    expect(report.sourcePrecedence).toEqual(DEFAULT_ARIA_DESCRIPTION_SOURCE_PRECEDENCE);
    expect(report.evidenceLevel).toBe('static_tool');
    expect(report.evidenceClaims).toEqual({
      conformance: false,
      browserExecuted: false,
      liveExecution: false,
      accessibleNameComputed: false,
    });
    expect(report.unknowns).toEqual([]);
    expect(report.findings).toEqual([
      {
        rule: ARIA_DESCRIPTION_TEXT_LOSS_RULE,
        status: 'description_text_lost',
        documentId: 'checkout',
        treeScope: 'main',
        elementId: 'cvc-input',
        beforeLocation: { path: 'src/checkout/Cvc.tsx', line: 10, column: 3 },
        afterLocation: { path: 'src/checkout/Cvc.tsx', line: 12, column: 3 },
        beforeSource: 'aria-describedby',
        referenceIds: ['cvc-help', 'cvc-empty'],
        contributingTargets: [
          {
            id: 'cvc-help',
            beforeLocation: { path: 'src/checkout/Cvc.tsx', line: 18, column: 5 },
            afterLocation: { path: 'src/checkout/Hints.tsx', line: 4, column: 2 },
          },
        ],
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(report.diagnostics).toEqual([
      {
        rule: ARIA_DESCRIPTION_TEXT_LOSS_RULE,
        location: { path: 'src/checkout/Cvc.tsx', line: 12, column: 3 },
        mapping: 'mapped',
        findingType: 'aria',
        wcag: ['1.3.1'],
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(secretMarker);
    expect(serialized).not.toContain(fallbackMarker);
  });

  it('respects explicit source precedence including higher-precedence fallbacks and native-description', () => {
    const before: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          'settings',
          [
            {
              elementId: 'primary-override',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 10 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['hint-a'] },
              fallbackSources: [
                { source: 'aria-description', resolution: 'resolved', text: 'Primary description' },
              ],
            },
            {
              elementId: 'native-rescue',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 20 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['hint-b'] },
            },
          ],
          [
            {
              id: 'hint-a',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 12 },
              resolution: 'resolved',
              text: 'Secondary target text',
            },
            {
              id: 'hint-b',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 22 },
              resolution: 'resolved',
              text: 'Table summary text',
            },
          ],
        ),
      ],
    };
    const after: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          'settings',
          [
            {
              elementId: 'primary-override',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 10 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['hint-a'] },
              fallbackSources: [
                { source: 'aria-description', resolution: 'resolved', text: 'Primary description' },
              ],
            },
            {
              elementId: 'native-rescue',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 20 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['hint-b'] },
              fallbackSources: [
                {
                  source: 'native-description',
                  resolution: 'resolved',
                  text: 'Native fallback summary',
                },
              ],
            },
          ],
          [
            {
              id: 'hint-a',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 12 },
              resolution: 'resolved',
              text: '',
            },
            {
              id: 'hint-b',
              treeScope: 'main',
              location: { path: 'src/Settings.tsx', line: 22 },
              resolution: 'resolved',
              text: '',
            },
          ],
        ),
      ],
    };

    const report = compareAriaDescriptionTextLoss(
      makeInput(before, after, {
        sourcePrecedence: ['aria-description', 'aria-describedby', 'native-description'],
      }),
    );
    expect(report.findings).toEqual([]);
    expect(report.unknowns).toEqual([]);
    expect(report.cleanRetained).toBe(2);
  });

  it('handles repeated target tokens, removed or swapped references, and unmapped rules accurately', () => {
    const before: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          'form',
          [
            {
              elementId: 'dup-token-el',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 5 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['h1', 'h1'] },
            },
            {
              elementId: 'removed-ref-el',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 15 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['h2'] },
            },
            {
              elementId: 'deleted-el',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 25 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['h2'] },
            },
          ],
          [
            {
              id: 'h1',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 8 },
              resolution: 'resolved',
              text: 'Repeated hint',
            },
            {
              id: 'h2',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 18 },
              resolution: 'resolved',
              text: 'Removed hint',
            },
          ],
        ),
      ],
    };
    const after: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          'form',
          [
            {
              elementId: 'dup-token-el',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 5 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['h1', 'h1'] },
            },
            {
              elementId: 'removed-ref-el',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 15 },
            },
            {
              elementId: 'added-el',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 35 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['h1'] },
            },
          ],
          [
            {
              id: 'h1',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 8 },
              resolution: 'resolved',
              text: '',
            },
            {
              id: 'h2',
              treeScope: 'main',
              location: { path: 'src/Form.tsx', line: 18 },
              resolution: 'resolved',
              text: '',
            },
          ],
        ),
      ],
    };

    const report = compareAriaDescriptionTextLoss(
      makeInput(before, after, { mappings: { version: '1.0.0', rules: [] } }),
    );
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      elementId: 'dup-token-el',
      referenceIds: ['h1'],
      contributingTargets: [
        {
          id: 'h1',
          beforeLocation: { path: 'src/Form.tsx', line: 8 },
          afterLocation: { path: 'src/Form.tsx', line: 8 },
        },
      ],
      mapping: 'unmapped',
      wcag: [],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(report.findings[0]?.findingType).toBeUndefined();
    expect(report.cleanRetained).toBe(1);
    expect(report.removedElements).toBe(1);
    expect(report.addedElements).toBe(1);
  });

  it('keeps unconfirmed hidden targets, scope changes, dynamic documents, and missing references unknown', () => {
    const baseElement: AriaDescriptionElement = {
      elementId: 'el',
      treeScope: 'main',
      location: { path: 'src/App.tsx', line: 5 },
      ariaDescribedby: { resolution: 'resolved', targetIds: ['t1'] },
    };
    const resolvedTarget: AriaDescriptionTarget = {
      id: 't1',
      treeScope: 'main',
      location: { path: 'src/App.tsx', line: 9 },
      resolution: 'resolved',
      text: 'Helpful copy',
    };

    const hiddenUnconfirmed = compareAriaDescriptionTextLoss(
      makeInput(
        { documents: [makeDoc('d', [baseElement], [{ ...resolvedTarget, hidden: true }])] },
        {
          documents: [makeDoc('d', [baseElement], [{ ...resolvedTarget, hidden: true, text: '' }])],
        },
      ),
    );
    expect(hiddenUnconfirmed.findings).toEqual([]);
    expect(hiddenUnconfirmed.unknowns[0]?.reason).toBe('incomplete_source_resolution');

    const scopeChanged = compareAriaDescriptionTextLoss(
      makeInput(
        { documents: [makeDoc('d', [baseElement], [resolvedTarget])] },
        {
          documents: [
            makeDoc(
              'd',
              [{ ...baseElement, treeScope: 'shadow' }],
              [{ ...resolvedTarget, treeScope: 'shadow', text: '' }],
            ),
          ],
        },
      ),
    );
    expect(scopeChanged.findings).toEqual([]);
    expect(scopeChanged.unknowns[0]?.reason).toBe('scope_changed');

    const dynamicDoc = compareAriaDescriptionTextLoss(
      makeInput(
        { documents: [makeDoc('d', [baseElement], [resolvedTarget])] },
        {
          documents: [
            makeDoc('d', [baseElement], [{ ...resolvedTarget, text: '' }], {
              dynamicContent: true,
            }),
          ],
        },
      ),
    );
    expect(dynamicDoc.findings).toEqual([]);
    expect(dynamicDoc.unknowns[0]?.reason).toBe('dynamic_document');

    const missingTarget = compareAriaDescriptionTextLoss(
      makeInput(
        { documents: [makeDoc('d', [baseElement], [resolvedTarget])] },
        { documents: [makeDoc('d', [baseElement], [])] },
      ),
    );
    expect(missingTarget.findings).toEqual([]);
    expect(missingTarget.unknowns[0]?.reason).toBe('unresolved_target_reference');

    const removedInIncomplete = compareAriaDescriptionTextLoss(
      makeInput(
        { documents: [makeDoc('d', [baseElement], [resolvedTarget])] },
        { documents: [makeDoc('d', [], [], { complete: false })] },
      ),
    );
    expect(removedInIncomplete.findings).toEqual([]);
    expect(removedInIncomplete.unknowns[0]?.reason).toBe('incomplete_document');
  });

  it('enforces strict input validation and resource bounds without mutating caller inputs', () => {
    const validSnap: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          'doc',
          [
            {
              elementId: 'field',
              treeScope: 'main',
              location: { path: 'src/Field.tsx', line: 5 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['hint'] },
            },
          ],
          [
            {
              id: 'hint',
              treeScope: 'main',
              location: { path: 'src/Field.tsx', line: 9 },
              resolution: 'resolved',
              text: 'Hint',
            },
          ],
        ),
      ],
    };
    const frozenInput = structuredClone(makeInput(validSnap, validSnap));
    Object.freeze(frozenInput);
    expect(() => compareAriaDescriptionTextLoss(frozenInput)).not.toThrow();

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(validSnap, validSnap, {
          provenance: { status: 'not-executed' as 'executed', tool: 't', toolVersion: '1.0.0' },
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(validSnap, validSnap, { sourcePrecedence: ['aria-description'] }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(validSnap, validSnap, {
          sourcePrecedence: ['aria-describedby', 'aria-describedby'],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(
          {
            documents: [
              makeDoc(
                'doc',
                [
                  {
                    elementId: 'field',
                    treeScope: 'main',
                    location: { path: '../outside.tsx', line: 1 },
                  },
                ],
                [],
              ),
            ],
          },
          validSnap,
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(
          {
            documents: [
              makeDoc(
                'doc',
                [],
                [
                  {
                    id: 'bad id',
                    treeScope: 'main',
                    location: { path: 'src/a.tsx', line: 1 },
                    resolution: 'resolved',
                    text: 'x',
                  },
                ],
              ),
            ],
          },
          validSnap,
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(
          {
            documents: [
              makeDoc(
                'doc',
                [],
                [
                  {
                    id: 'hint',
                    treeScope: 'main',
                    location: { path: 'src/a.tsx', line: 1 },
                    resolution: 'incomplete',
                    text: 'should-be-rejected',
                  } as unknown as AriaDescriptionTarget,
                ],
              ),
            ],
          },
          validSnap,
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(
          {
            documents: [
              makeDoc(
                'doc',
                [],
                [
                  {
                    id: 'hint',
                    treeScope: 'main',
                    location: { path: 'src/a.tsx', line: 1 },
                    resolution: 'resolved',
                    text: 'a'.repeat(ARIA_DESCRIPTION_MAX_TEXT_LENGTH + 1),
                  },
                ],
              ),
            ],
          },
          validSnap,
        ),
      ),
    ).toThrow('invalid normalized input');

    const tooManyDocs = Array.from({ length: ARIA_DESCRIPTION_MAX_DOCUMENTS + 1 }, (_, index) =>
      makeDoc(`doc-${index}`, [], []),
    );
    expect(() =>
      compareAriaDescriptionTextLoss(makeInput({ documents: tooManyDocs }, validSnap)),
    ).toThrow('invalid normalized input');

    const tooManyElements = Array.from(
      { length: ARIA_DESCRIPTION_MAX_ELEMENTS + 1 },
      (_, index) => ({
        elementId: `el-${index}`,
        treeScope: 'main',
        location: { path: 'src/a.tsx', line: index + 1 },
      }),
    );
    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput({ documents: [makeDoc('doc', tooManyElements, [])] }, validSnap),
      ),
    ).toThrow('invalid normalized input');

    const tooManyTargets = Array.from({ length: ARIA_DESCRIPTION_MAX_TARGETS + 1 }, (_, index) => ({
      id: `t-${index}`,
      treeScope: 'main',
      location: { path: 'src/a.tsx', line: index + 1 },
      resolution: 'resolved' as const,
      text: 'ok',
    }));
    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput({ documents: [makeDoc('doc', [], tooManyTargets)] }, validSnap),
      ),
    ).toThrow('invalid normalized input');

    const tooManyRefs = Array.from(
      { length: ARIA_DESCRIPTION_MAX_REFERENCES_PER_ELEMENT + 1 },
      (_, index) => `t-${index}`,
    );
    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(
          {
            documents: [
              makeDoc(
                'doc',
                [
                  {
                    elementId: 'el',
                    treeScope: 'main',
                    location: { path: 'src/a.tsx', line: 1 },
                    ariaDescribedby: { resolution: 'resolved', targetIds: tooManyRefs },
                  },
                ],
                [],
              ),
            ],
          },
          validSnap,
        ),
      ),
    ).toThrow('invalid normalized input');

    const chunk = 'x'.repeat(ARIA_DESCRIPTION_MAX_TEXT_LENGTH);
    const overTotalCharsCount =
      Math.floor(ARIA_DESCRIPTION_MAX_TOTAL_TEXT_CHARS / chunk.length) + 1;
    const overTotalTargets = Array.from({ length: overTotalCharsCount }, (_, index) => ({
      id: `big-${index}`,
      treeScope: 'main',
      location: { path: 'src/a.tsx', line: index + 1 },
      resolution: 'resolved' as const,
      text: chunk,
    }));
    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput({ documents: [makeDoc('doc', [], overTotalTargets)] }, validSnap),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(
          {
            documents: [
              makeDoc(
                'doc',
                [
                  {
                    elementId: 'dup',
                    treeScope: 'main',
                    location: { path: 'src/a.tsx', line: 1 },
                  },
                  {
                    elementId: 'dup',
                    treeScope: 'main',
                    location: { path: 'src/a.tsx', line: 2 },
                  },
                ],
                [],
              ),
            ],
          },
          validSnap,
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareAriaDescriptionTextLoss(
        makeInput(
          {
            documents: [
              makeDoc(
                'doc',
                [
                  {
                    elementId: 'el',
                    treeScope: 'main',
                    location: { path: 'src/a.tsx', line: 1 },
                    fallbackSources: [
                      { source: 'title', resolution: 'resolved', text: 'a' },
                      { source: 'title', resolution: 'resolved', text: 'b' },
                    ],
                  },
                ],
                [],
              ),
            ],
          },
          validSnap,
        ),
      ),
    ).toThrow('invalid normalized input');

    const sparseDocs: AriaDescriptionDocument[] = [];
    sparseDocs[1] = makeDoc('doc', [], []);
    expect(() =>
      compareAriaDescriptionTextLoss(makeInput({ documents: sparseDocs }, validSnap)),
    ).toThrow('invalid normalized input');

    const protoSnap: AriaDescriptionSnapshot = {
      documents: [
        makeDoc(
          '__proto__',
          [
            {
              elementId: 'constructor',
              treeScope: 'toString',
              location: { path: 'src/Proto.tsx', line: 2 },
              ariaDescribedby: { resolution: 'resolved', targetIds: ['valueOf'] },
            },
          ],
          [
            {
              id: 'valueOf',
              treeScope: 'toString',
              location: { path: 'src/Proto.tsx', line: 5 },
              resolution: 'resolved',
              text: 'Nonempty',
            },
          ],
        ),
      ],
    };
    const protoAfter: AriaDescriptionSnapshot = {
      documents: [
        makeDoc('__proto__', protoSnap.documents[0]!.elements, [
          {
            id: 'valueOf',
            treeScope: 'toString',
            location: { path: 'src/Proto.tsx', line: 5 },
            resolution: 'resolved',
            text: '',
          },
        ]),
      ],
    };
    const protoReport = compareAriaDescriptionTextLoss(makeInput(protoSnap, protoAfter));
    expect(protoReport.findings).toHaveLength(1);
    expect(protoReport.findings[0]?.elementId).toBe('constructor');
  });
});

describe('AccessFirst ARIA description text loss corpus v1', () => {
  it('replays independent clean, defect, and unknown cases and scores precision and recall by exact witness', () => {
    const corpus = loadCorpus();
    const defectTotals = { truePositives: 0, extras: 0, misses: 0 };
    const unknownTotals = { truePositives: 0, extras: 0, misses: 0 };
    let cleanCases = 0;
    let defectCases = 0;
    let unknownCases = 0;

    for (const item of corpus.cases) {
      if (item.label === 'clean') {
        expect(item.expectedWitnesses, `${item.id}: clean case has no defect labels`).toEqual([]);
        expect(item.expectedUnknowns, `${item.id}: clean case has no unknown labels`).toEqual([]);
        cleanCases++;
      } else if (item.label === 'defect') {
        expect(
          item.expectedWitnesses.length,
          `${item.id}: defect case has at least one witness`,
        ).toBeGreaterThan(0);
        defectCases++;
      } else {
        expect(item.expectedWitnesses, `${item.id}: unknown case has no defect labels`).toEqual([]);
        expect(
          item.expectedUnknowns.length,
          `${item.id}: unknown case has at least one unknown label`,
        ).toBeGreaterThan(0);
        unknownCases++;
      }

      const report = compareAriaDescriptionTextLoss({
        provenance: corpus.provenance,
        mappings: corpus.mappings,
        ...(item.sourcePrecedence === undefined ? {} : { sourcePrecedence: item.sourcePrecedence }),
        before: item.before,
        after: item.after,
      });

      const serialized = JSON.stringify(report);
      for (const descriptionString of [
        ...collectInputStrings(item.before),
        ...collectInputStrings(item.after),
      ]) {
        expect(serialized, `${item.id}: must not copy description strings`).not.toContain(
          descriptionString,
        );
      }

      const unknownScore = scoreExactWitnesses(report.unknowns, item.expectedUnknowns);
      expect(unknownScore.extras, `${item.id}: unexpected unknown witnesses`).toBe(0);
      expect(unknownScore.misses, `${item.id}: missed unknown witnesses`).toBe(0);
      unknownTotals.truePositives += unknownScore.truePositives;
      unknownTotals.extras += unknownScore.extras;
      unknownTotals.misses += unknownScore.misses;

      if (item.label === 'unknown') {
        expect(
          report.findings,
          `${item.id}: unknowns must stay separate from defect score`,
        ).toEqual([]);
        continue;
      }

      const defectScore = scoreExactWitnesses(report.findings, item.expectedWitnesses);
      expect(defectScore.extras, `${item.id}: extra or mislocated defect witnesses`).toBe(0);
      expect(defectScore.misses, `${item.id}: missed defect witnesses`).toBe(0);
      defectTotals.truePositives += defectScore.truePositives;
      defectTotals.extras += defectScore.extras;
      defectTotals.misses += defectScore.misses;
    }

    const precision =
      defectTotals.truePositives / (defectTotals.truePositives + defectTotals.extras);
    const recall = defectTotals.truePositives / (defectTotals.truePositives + defectTotals.misses);

    console.info('AccessFirst ARIA description text loss corpus v1 scores', {
      cleanCases,
      defectCases,
      unknownCases,
      defects: { ...defectTotals, precision, recall },
      unknowns: unknownTotals,
    });

    expect(cleanCases).toBe(4);
    expect(defectCases).toBe(5);
    expect(unknownCases).toBe(2);
    expect(defectTotals).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(unknownTotals).toEqual({ truePositives: 5, extras: 0, misses: 0 });
  });

  it('penalizes mutated owner or contributing target locations even when defect totals match', () => {
    const corpus = loadCorpus();
    const multiTargetCase = corpus.cases.find(({ id }) => id === 'multiple-targets-all-emptied')!;
    const report = compareAriaDescriptionTextLoss({
      provenance: corpus.provenance,
      mappings: corpus.mappings,
      before: multiTargetCase.before,
      after: multiTargetCase.after,
    });

    const wrongOwnerLocation = multiTargetCase.expectedWitnesses.map((witness) => ({
      ...witness,
      afterLocation: { ...witness.afterLocation, line: 999 },
    }));
    expect(scoreExactWitnesses(report.findings, wrongOwnerLocation)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });

    const wrongTargetLocation = multiTargetCase.expectedWitnesses.map((witness) => ({
      ...witness,
      contributingTargets: witness.contributingTargets.map((target, index) =>
        index === 0 ? { ...target, afterLocation: { ...target.afterLocation, line: 888 } } : target,
      ),
    }));
    expect(scoreExactWitnesses(report.findings, wrongTargetLocation)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
