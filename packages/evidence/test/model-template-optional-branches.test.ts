import { describe, expect, it } from 'vitest';
import {
  MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS,
  MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
  reviewModelTemplateOptionalBranches,
  type ModelTemplateBranchCondition,
  type ModelTemplateBranchDocument,
  type ModelTemplateBranchNode,
  type ModelTemplateOptionalBranchInventory,
  type ModelTemplateVariableDeclaration,
} from '../src/model-template-optional-branches.js';

const input = (variableId: string, optional = true): ModelTemplateVariableDeclaration => ({
  variableId,
  optional,
});

const literal = (line?: number): ModelTemplateBranchNode =>
  line === undefined ? { kind: 'literal' } : { kind: 'literal', line };

const use = (
  useSiteId: string,
  variableId: string,
  line: number,
  hasFallback = false,
): ModelTemplateBranchNode => ({
  kind: 'substitution',
  useSiteId,
  variableId,
  line,
  hasFallback,
});

const branch = (
  condition: ModelTemplateBranchCondition,
  thenBranch: readonly ModelTemplateBranchNode[],
  elseBranch?: readonly ModelTemplateBranchNode[],
): ModelTemplateBranchNode =>
  elseBranch === undefined
    ? { kind: 'conditional', condition, thenBranch }
    : { kind: 'conditional', condition, thenBranch, elseBranch };

const present = (variableId: string): ModelTemplateBranchCondition => ({
  kind: 'present',
  variableId,
});

const absent = (variableId: string): ModelTemplateBranchCondition => ({
  kind: 'absent',
  variableId,
});

const template = (
  templateId: string,
  inputs: readonly ModelTemplateVariableDeclaration[],
  body: readonly ModelTemplateBranchNode[],
): ModelTemplateBranchDocument => ({
  templateId,
  inputs,
  body,
});

const inventory = (
  ...templates: readonly ModelTemplateBranchDocument[]
): ModelTemplateOptionalBranchInventory => ({
  templates,
});

const deepFreeze = <T>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
};

describe('reviewModelTemplateOptionalBranches', () => {
  it('reports a newly unguarded optional variable read with variable ID, condition path, and line', () => {
    const before = inventory(
      template(
        'review-prompt',
        [input('summary', true)],
        [branch(present('summary'), [literal(1), use('use-summary', 'summary', 2)])],
      ),
    );
    const after = inventory(
      template(
        'review-prompt',
        [input('summary', true)],
        [literal(1), use('use-summary', 'summary', 4)],
      ),
    );

    expect(reviewModelTemplateOptionalBranches(before, after)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'review-prompt',
          useSiteId: 'use-summary',
          variableId: 'summary',
          line: 4,
          conditionPath: [],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('ignores pre-existing unguarded reads even when their source line changes', () => {
    const before = inventory(
      template('review-prompt', [input('summary', true)], [use('use-summary', 'summary', 3)]),
    );
    const after = inventory(
      template(
        'review-prompt',
        [input('summary', true)],
        [literal(1), literal(2), use('use-summary', 'summary', 9)],
      ),
    );

    expect(reviewModelTemplateOptionalBranches(before, after)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('propagates nested guards and skips contradictory branches', () => {
    const before = inventory(
      template(
        'nested-prompt',
        [input('a', true), input('b', true), input('req', false)],
        [
          branch(present('a'), [
            branch(
              present('b'),
              [use('use-a-inner', 'a', 3), use('use-b-inner', 'b', 4)],
              [use('use-a-else', 'a', 6)],
            ),
            // Contradictory branch: a is already known present
            branch(absent('a'), [use('dead-branch-b', 'b', 9)]),
          ]),
          // Contradictory branch: req is declared non-optional (always present)
          branch(present('req'), [literal(11)], [use('dead-req-else', 'b', 13)]),
        ],
      ),
    );

    const after = inventory(
      template(
        'nested-prompt',
        [input('a', true), input('b', true), input('req', true)],
        [
          branch(present('a'), [
            branch(
              present('b'),
              [use('use-a-inner', 'a', 3), use('use-b-inner', 'b', 4)],
              [use('use-a-else', 'a', 6), use('use-b-else', 'b', 7)],
            ),
            branch(absent('a'), [use('dead-branch-b', 'b', 9)], [use('live-else-b', 'b', 10)]),
          ]),
          // req became optional, so the else branch is now reachable and exposes b
          branch(present('req'), [literal(11)], [use('dead-req-else', 'b', 13)]),
        ],
      ),
    );

    expect(reviewModelTemplateOptionalBranches(before, after)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'nested-prompt',
          useSiteId: 'use-b-else',
          variableId: 'b',
          line: 7,
          conditionPath: [
            { variableId: 'a', test: 'present', branch: 'then', outcome: 'present' },
            { variableId: 'b', test: 'present', branch: 'else', outcome: 'absent' },
          ],
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'nested-prompt',
          useSiteId: 'live-else-b',
          variableId: 'b',
          line: 10,
          conditionPath: [
            { variableId: 'a', test: 'present', branch: 'then', outcome: 'present' },
            { variableId: 'a', test: 'absent', branch: 'else', outcome: 'present' },
          ],
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'nested-prompt',
          useSiteId: 'dead-req-else',
          variableId: 'b',
          line: 13,
          conditionPath: [
            { variableId: 'req', test: 'present', branch: 'else', outcome: 'absent' },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('handles inverted checks by guarding elseBranch and flagging thenBranch', () => {
    const before = inventory(
      template(
        'inverted-prompt',
        [input('note', true), input('other', true)],
        [
          branch(present('note'), [use('use-note', 'note', 2)], [literal(4)]),
          branch(absent('note'), [literal(6)], [use('use-note-else', 'note', 8)]),
        ],
      ),
    );
    const after = inventory(
      template(
        'inverted-prompt',
        [input('note', true), input('other', true)],
        [
          // Flipped guard: now reads note when note is known absent, and skips contradiction inside
          branch(
            absent('note'),
            [
              use('use-note', 'note', 2),
              branch(present('note'), [use('dead-contradiction', 'other', 3)]),
            ],
            [use('use-note-else', 'note', 8)],
          ),
        ],
      ),
    );

    expect(reviewModelTemplateOptionalBranches(before, after)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'inverted-prompt',
          useSiteId: 'use-note',
          variableId: 'note',
          line: 2,
          conditionPath: [
            { variableId: 'note', test: 'absent', branch: 'then', outcome: 'absent' },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports a sibling use after a conditional because presence does not leak past the branch', () => {
    const before = inventory(
      template(
        'sibling-prompt',
        [input('context', true)],
        [branch(present('context'), [use('guarded-use', 'context', 2)], [literal(4)]), literal(5)],
      ),
    );
    const after = inventory(
      template(
        'sibling-prompt',
        [input('context', true)],
        [
          branch(present('context'), [use('guarded-use', 'context', 2)], [literal(4)]),
          use('sibling-use', 'context', 6),
        ],
      ),
    );

    expect(reviewModelTemplateOptionalBranches(before, after)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'sibling-prompt',
          useSiteId: 'sibling-use',
          variableId: 'context',
          line: 6,
          conditionPath: [],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('treats explicit fallback values as guarded and reports when a fallback is removed', () => {
    const before = inventory(
      template(
        'fallback-prompt',
        [input('title', true), input('subtitle', true)],
        [use('use-title', 'title', 2, true), use('use-subtitle', 'subtitle', 3, true)],
      ),
    );
    const after = inventory(
      template(
        'fallback-prompt',
        [input('title', true), input('subtitle', true)],
        [use('use-title', 'title', 2, true), use('use-subtitle', 'subtitle', 3, false)],
      ),
    );

    expect(reviewModelTemplateOptionalBranches(before, after)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'fallback-prompt',
          useSiteId: 'use-subtitle',
          variableId: 'subtitle',
          line: 3,
          conditionPath: [],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('isolates repeated variable and use-site names across different templates', () => {
    const before = inventory(
      template('tpl-alpha', [input('summary', false)], [use('slot-1', 'summary', 2)]),
      template(
        'tpl-beta',
        [input('summary', true)],
        [branch(present('summary'), [use('slot-1', 'summary', 5)])],
      ),
      template('tpl-gamma', [input('summary', true)], [use('slot-1', 'summary', 8)]),
    );
    const after = inventory(
      // tpl-alpha still declares summary required -> clean
      template('tpl-alpha', [input('summary', false)], [use('slot-1', 'summary', 2)]),
      // tpl-beta dropped its guard -> newly unguarded
      template('tpl-beta', [input('summary', true)], [use('slot-1', 'summary', 5)]),
      // tpl-gamma was already unguarded -> not newly unguarded
      template('tpl-gamma', [input('summary', true)], [use('slot-1', 'summary', 8)]),
    );

    expect(reviewModelTemplateOptionalBranches(before, after)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'tpl-beta',
          useSiteId: 'slot-1',
          variableId: 'summary',
          line: 5,
          conditionPath: [],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('produces identical deterministic output for reordered inventories without mutating inputs', () => {
    const tplA = template(
      'alpha',
      [input('x', true), input('y', true)],
      [branch(present('x'), [use('u1', 'x', 2)]), branch(present('y'), [use('u2', 'y', 5)])],
    );
    const tplB = template('beta', [input('z', true)], [branch(present('z'), [use('u1', 'z', 3)])]);
    const tplAAfter = template(
      'alpha',
      [input('y', true), input('x', true)],
      [use('u2', 'y', 9), use('u1', 'x', 2)],
    );
    const tplBAfter = template('beta', [input('z', true)], [use('u1', 'z', 4)]);

    const orderedBefore = deepFreeze(inventory(tplA, tplB));
    const orderedAfter = deepFreeze(inventory(tplAAfter, tplBAfter));
    const reorderedBefore = deepFreeze(inventory(tplB, tplA));
    const reorderedAfter = deepFreeze(inventory(tplBAfter, tplAAfter));

    const first = reviewModelTemplateOptionalBranches(orderedBefore, orderedAfter);
    const second = reviewModelTemplateOptionalBranches(reorderedBefore, reorderedAfter);

    expect(first).toEqual(second);
    expect(first.diagnostics).toEqual([
      {
        code: 'unguarded-optional-variable-read',
        templateId: 'alpha',
        useSiteId: 'u1',
        variableId: 'x',
        line: 2,
        conditionPath: [],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unguarded-optional-variable-read',
        templateId: 'alpha',
        useSiteId: 'u2',
        variableId: 'y',
        line: 9,
        conditionPath: [],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unguarded-optional-variable-read',
        templateId: 'beta',
        useSiteId: 'u1',
        variableId: 'z',
        line: 4,
        conditionPath: [],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive for unknown or unsupported branch conditions', () => {
    const valid = inventory(template('p', [input('x', true)], [literal(1)]));
    const explicitUnknown = inventory(
      template('p', [input('x', true)], [branch({ kind: 'unknown' }, [use('u1', 'x', 2)])]),
    );
    const unknownInsideDeadBranch = inventory(
      template(
        'p',
        [input('x', false)],
        [branch(absent('x'), [branch({ kind: 'unknown' }, [literal(3)])])],
      ),
    );
    const unrecognizedCondition = {
      templates: [
        {
          templateId: 'p',
          inputs: [input('x', true)],
          body: [
            {
              kind: 'conditional',
              condition: { kind: 'expression', variableId: 'x' },
              thenBranch: [use('u1', 'x', 2)],
            },
          ],
        },
      ],
    } as unknown as ModelTemplateOptionalBranchInventory;

    for (const candidate of [explicitUnknown, unknownInsideDeadBranch, unrecognizedCondition]) {
      expect(reviewModelTemplateOptionalBranches(valid, candidate)).toEqual({
        validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
      expect(reviewModelTemplateOptionalBranches(candidate, valid).status).toBe('inconclusive');
    }
  });

  it('returns inconclusive for malformed trees, prompt content fields, and invalid data', () => {
    const valid = inventory(template('p', [input('x', true)], [literal(1)]));

    const cyclicNode: Record<string, unknown> = {
      kind: 'conditional',
      condition: { kind: 'present', variableId: 'x' },
      thenBranch: [],
    };
    (cyclicNode.thenBranch as unknown[]).push(cyclicNode);

    const accessorObject: Record<string, unknown> = {};
    Object.defineProperty(accessorObject, 'templates', {
      enumerable: true,
      get() {
        throw new Error('getter invoked');
      },
    });

    const sparseTemplates = new Array<ModelTemplateBranchDocument>(1);

    const invalidCases: unknown[] = [
      null,
      'not-an-inventory',
      { templates: [], extra: true },
      { templates: sparseTemplates },
      accessorObject,
      new Map(),
      // Raw prompt text on literal segment or substitution must be rejected
      {
        templates: [
          {
            templateId: 'p',
            inputs: [input('x', true)],
            body: [{ kind: 'literal', text: 'raw prompt content' }],
          },
        ],
      },
      {
        templates: [
          {
            templateId: 'p',
            inputs: [input('x', true)],
            body: [
              {
                kind: 'substitution',
                useSiteId: 'u1',
                variableId: 'x',
                line: 1,
                hasFallback: true,
                fallbackValue: 'secret fallback',
              },
            ],
          },
        ],
      },
      // Duplicate templateId
      inventory(template('dup', [], []), template('dup', [], [])),
      // Duplicate variableId in inputs
      inventory(template('p', [input('x', true), input('x', false)], [])),
      // Duplicate useSiteId across branches in the same template
      inventory(
        template(
          'p',
          [input('x', true)],
          [branch(present('x'), [use('dup-site', 'x', 2)], [use('dup-site', 'x', 4)])],
        ),
      ),
      // Undeclared variable in substitution
      inventory(template('p', [], [use('u1', 'missing', 1)])),
      // Undeclared variable in condition
      inventory(template('p', [], [branch(present('missing'), [literal(1)])])),
      // Invalid line numbers
      inventory(template('p', [input('x', true)], [use('u1', 'x', 0)])),
      inventory(template('p', [input('x', true)], [use('u1', 'x', 1.5)])),
      inventory(template('p', [input('x', true)], [literal(-2)])),
      // Invalid identifier
      inventory(template('bad template id', [input('x', true)], [])),
      inventory(template('p', [input('x'.repeat(129), true)], [])),
      // Non-boolean optional / hasFallback
      {
        templates: [{ templateId: 'p', inputs: [{ variableId: 'x', optional: 'yes' }], body: [] }],
      },
      {
        templates: [
          {
            templateId: 'p',
            inputs: [input('x', true)],
            body: [{ kind: 'substitution', useSiteId: 'u1', variableId: 'x', line: 1 }],
          },
        ],
      },
      // Unsupported node kind and malformed elseBranch
      {
        templates: [
          { templateId: 'p', inputs: [input('x', true)], body: [{ kind: 'loop', items: 'x' }] },
        ],
      },
      {
        templates: [
          {
            templateId: 'p',
            inputs: [input('x', true)],
            body: [
              {
                kind: 'conditional',
                condition: present('x'),
                thenBranch: [],
                elseBranch: null,
              },
            ],
          },
        ],
      },
      // Cyclic tree
      { templates: [{ templateId: 'p', inputs: [input('x', true)], body: [cyclicNode] }] },
    ];

    for (const invalid of invalidCases) {
      const result = reviewModelTemplateOptionalBranches(
        valid,
        invalid as ModelTemplateOptionalBranchInventory,
      );
      expect(result).toEqual({
        validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('enforces input branch depth bounds and output diagnostic bounds', () => {
    const empty = inventory(template('p', [input('x', true), input('y', true)], []));

    // Build nested conditionals of depth maxBranchDepth (valid) and maxBranchDepth + 1 (rejected)
    const nestedOfDepth = (depth: number): ModelTemplateOptionalBranchInventory => {
      let nodes: readonly ModelTemplateBranchNode[] = [use('leaf', 'y', depth + 1)];
      for (let i = 0; i < depth; i++) {
        nodes = [branch(present('x'), nodes)];
      }
      return inventory(template('p', [input('x', true), input('y', true)], nodes));
    };

    const atDepthLimit = reviewModelTemplateOptionalBranches(
      empty,
      nestedOfDepth(MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxBranchDepth),
    );
    expect(atDepthLimit.status).toBe('complete');
    expect(atDepthLimit.diagnostics).toHaveLength(1);
    const firstDiag = atDepthLimit.diagnostics[0];
    expect(firstDiag?.code).toBe('unguarded-optional-variable-read');
    if (firstDiag?.code === 'unguarded-optional-variable-read') {
      expect(firstDiag.conditionPath).toHaveLength(
        MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxBranchDepth,
      );
    }

    const overDepthLimit = reviewModelTemplateOptionalBranches(
      empty,
      nestedOfDepth(MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxBranchDepth + 1),
    );
    expect(overDepthLimit).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });

    // Output diagnostic ceiling: maxDiagnostics succeeds, maxDiagnostics + 1 fails closed
    const manyUses = (count: number): ModelTemplateOptionalBranchInventory =>
      inventory(
        template(
          'p',
          [input('x', true)],
          Array.from({ length: count }, (_, idx) => use(`site-${idx + 1}`, 'x', idx + 1)),
        ),
      );

    const atOutputLimit = reviewModelTemplateOptionalBranches(
      inventory(template('p', [input('x', true)], [])),
      manyUses(MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxDiagnostics),
    );
    expect(atOutputLimit.status).toBe('complete');
    expect(atOutputLimit.diagnostics).toHaveLength(
      MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxDiagnostics,
    );

    const overOutputLimit = reviewModelTemplateOptionalBranches(
      inventory(template('p', [input('x', true)], [])),
      manyUses(MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxDiagnostics + 1),
    );
    expect(overOutputLimit).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });

    // Input template, input-declaration, and node-count ceilings
    const overTemplates = inventory(
      ...Array.from(
        { length: MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxTemplates + 1 },
        (_, idx) => template(`t-${idx}`, [], []),
      ),
    );
    expect(reviewModelTemplateOptionalBranches(empty, overTemplates).status).toBe('inconclusive');

    const overInputs = inventory(
      template(
        'p',
        Array.from(
          { length: MODEL_TEMPLATE_OPTIONAL_BRANCHES_LIMITS.maxInputsPerTemplate + 1 },
          (_, idx) => input(`v_${idx}`, true),
        ),
        [],
      ),
    );
    expect(reviewModelTemplateOptionalBranches(empty, overInputs).status).toBe('inconclusive');

    const overNodes = inventory(
      template(
        'p',
        [input('x', true)],
        [
          branch(
            present('x'),
            Array.from({ length: 1_000 }, () => literal()),
            Array.from({ length: 1_000 }, () => literal()),
          ),
        ],
      ),
    );
    expect(reviewModelTemplateOptionalBranches(empty, overNodes).status).toBe('inconclusive');
  });

  it('detects wrong-variable guards, newly reachable resolved contradictions, and prototype-named identifiers', () => {
    const beforeWrongGuard = inventory(
      template(
        'guard-swap',
        [input('x', true), input('y', true)],
        [
          branch(present('x'), [use('u-x', 'x', 2)]),
          branch(present('x'), [branch(absent('x'), [use('u-dead', 'y', 5)])]),
        ],
      ),
    );
    const afterWrongGuard = inventory(
      template(
        'guard-swap',
        [input('x', true), input('y', true)],
        [branch(present('y'), [use('u-x', 'x', 2)]), branch(present('x'), [use('u-dead', 'y', 5)])],
      ),
    );

    expect(
      reviewModelTemplateOptionalBranches(beforeWrongGuard, afterWrongGuard).diagnostics,
    ).toEqual([
      {
        code: 'unguarded-optional-variable-read',
        templateId: 'guard-swap',
        useSiteId: 'u-x',
        variableId: 'x',
        line: 2,
        conditionPath: [{ variableId: 'y', test: 'present', branch: 'then', outcome: 'present' }],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unguarded-optional-variable-read',
        templateId: 'guard-swap',
        useSiteId: 'u-dead',
        variableId: 'y',
        line: 5,
        conditionPath: [{ variableId: 'x', test: 'present', branch: 'then', outcome: 'present' }],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const nullProtoBefore = Object.assign(Object.create(null), {
      templates: [
        Object.assign(Object.create(null), {
          templateId: 'toString',
          inputs: [
            Object.assign(Object.create(null), { variableId: 'constructor', optional: true }),
          ],
          body: [
            Object.assign(Object.create(null), {
              kind: 'conditional',
              condition: Object.assign(Object.create(null), {
                kind: 'present',
                variableId: 'constructor',
              }),
              thenBranch: [
                Object.assign(Object.create(null), {
                  kind: 'substitution',
                  useSiteId: '__proto__',
                  variableId: 'constructor',
                  line: 3,
                  hasFallback: false,
                }),
              ],
            }),
          ],
        }),
      ],
    }) as ModelTemplateOptionalBranchInventory;
    const nullProtoAfter = inventory(
      template('toString', [input('constructor', true)], [use('__proto__', 'constructor', 4)]),
    );

    expect(reviewModelTemplateOptionalBranches(nullProtoBefore, nullProtoAfter)).toEqual({
      validatorVersion: MODEL_TEMPLATE_OPTIONAL_BRANCHES_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unguarded-optional-variable-read',
          templateId: 'toString',
          useSiteId: '__proto__',
          variableId: 'constructor',
          line: 4,
          conditionPath: [],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });
});
