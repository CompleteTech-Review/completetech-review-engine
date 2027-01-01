import { describe, expect, it } from 'vitest';
import { compareModelTemplateIncludeBindings as compare } from '../src/model-template-include-bindings.js';

const declaration = (templateId: string, variable: string, required: boolean) => ({
  templateId,
  variable,
  required,
  file: `templates/${templateId}.hbs`,
  line: 1,
});
const include = (
  callerTemplateId: string,
  includedTemplateId: string,
  line: number,
  mappings: Record<string, { kind: 'caller'; variable: string } | { kind: 'literal' }> = {},
) => ({
  callerTemplateId,
  includedTemplateId,
  file: `templates/${callerTemplateId}.hbs`,
  line,
  mappings,
  complete: true,
  dynamic: false,
});
const snapshot = (
  declarations: ReturnType<typeof declaration>[],
  includes: ReturnType<typeof include>[] = [],
) => ({
  complete: true,
  declarations,
  includes,
});
const none = { status: 'complete', evidenceLevel: 'model_inferred', diagnostics: [] };

describe('compareModelTemplateIncludeBindings', () => {
  it('reports each of two parent call sites missing the newly required fragment input', () => {
    const before = snapshot(
      [
        declaration('fragment', 'region', false),
        declaration('alpha', 'region', true),
        declaration('beta', 'region', true),
      ],
      [
        include('alpha', 'fragment', 10, { region: { kind: 'caller', variable: 'region' } }),
        include('beta', 'fragment', 20, { region: { kind: 'caller', variable: 'region' } }),
      ],
    );
    const after = snapshot(
      [
        declaration('fragment', 'region', true),
        declaration('alpha', 'region', true),
        declaration('beta', 'region', true),
      ],
      [include('alpha', 'fragment', 10), include('beta', 'fragment', 20)],
    );
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'required-include-binding-missing',
        callerTemplateId: 'alpha',
        includedTemplateId: 'fragment',
        file: 'templates/alpha.hbs',
        line: 10,
        variable: 'region',
        includeChain: [
          {
            callerTemplateId: 'alpha',
            includedTemplateId: 'fragment',
            file: 'templates/alpha.hbs',
            line: 10,
          },
        ],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'required-include-binding-missing',
        callerTemplateId: 'beta',
        includedTemplateId: 'fragment',
        file: 'templates/beta.hbs',
        line: 20,
        variable: 'region',
        includeChain: [
          {
            callerTemplateId: 'beta',
            includedTemplateId: 'fragment',
            file: 'templates/beta.hbs',
            line: 20,
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('follows a transitive alias rename to the retained caller and reports a deterministic chain', () => {
    const before = snapshot(
      [
        declaration('leaf', 'newName', false),
        declaration('middle', 'renamed', true),
        declaration('root', 'input', true),
      ],
      [
        include('root', 'middle', 4, { renamed: { kind: 'caller', variable: 'input' } }),
        include('middle', 'leaf', 8, { newName: { kind: 'caller', variable: 'renamed' } }),
      ],
    );
    const after = snapshot(
      before.declarations.map((item) =>
        item.templateId === 'leaf' ? { ...item, required: true } : item,
      ),
      [
        include('root', 'middle', 4),
        include('middle', 'leaf', 8, { newName: { kind: 'caller', variable: 'renamed' } }),
      ],
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        callerTemplateId: 'root',
        variable: 'renamed',
        includeChain: [
          { callerTemplateId: 'root', includedTemplateId: 'middle', line: 4 },
          { callerTemplateId: 'middle', includedTemplateId: 'leaf', line: 8 },
        ],
      },
    ]);
  });

  it('accepts local literal bindings and ignores optional variables', () => {
    const before = snapshot([
      declaration('fragment', 'fixed', false),
      declaration('fragment', 'maybe', false),
    ]);
    const after = snapshot(
      [
        declaration('fragment', 'fixed', true),
        declaration('fragment', 'maybe', false),
        declaration('root', 'x', true),
      ],
      [include('root', 'fragment', 2, { fixed: { kind: 'literal' } })],
    );
    expect(compare(before, after)).toMatchObject(none);
  });

  it('returns inconclusive for cycles and dynamic or incomplete includes', () => {
    const base = snapshot([declaration('a', 'x', false), declaration('b', 'x', false)]);
    const cases = [
      snapshot(base.declarations, [include('a', 'b', 1), include('b', 'a', 2)]),
      snapshot(base.declarations, [{ ...include('a', 'b', 1), dynamic: true }]),
      snapshot(base.declarations, [{ ...include('a', 'b', 1), complete: false }]),
    ];
    for (const candidate of cases)
      expect(compare(base, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
  });

  it('rejects oversized fan-out and keeps literal values and prompt content out of diagnostics', () => {
    const oversized = snapshot(
      [declaration('leaf', 'secret', false)],
      Array.from({ length: 2_001 }, (_, i) => include(`root${i}`, 'leaf', i + 1)),
    );
    expect(compare(snapshot([]), oversized)).toMatchObject({ status: 'inconclusive' });
    const before = snapshot(
      [declaration('leaf', 'secret', false), declaration('root', 'alias', true)],
      [include('root', 'leaf', 3, { secret: { kind: 'caller', variable: 'alias' } })],
    );
    const after = snapshot(
      [declaration('leaf', 'secret', true), declaration('root', 'alias', true)],
      [include('root', 'leaf', 3)],
    );
    const output = JSON.stringify(compare(before, after));
    expect(output).not.toContain('private literal value');
    expect(output).not.toContain('prompt body');
  });
});
