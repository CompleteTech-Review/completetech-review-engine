import { describe, expect, it } from 'vitest';
import {
  compareSpdxLocalDefinitions,
  SPDX_LOCAL_DEFINITION_DRIFT_VERSION,
  type SpdxLocalDefinitionInventory,
} from '../src/spdx-local-definition-drift.js';

const base = () =>
  ({
    observations: [
      {
        name: 'widget',
        version: '1.0.0',
        expression: 'LicenseRef-custom',
        sourceDocument: 'root.spdx',
        fileReferences: ['src/widget.ts'],
      },
    ],
    definitions: [
      {
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-custom',
        contentIdentity: 'sha256:old',
      },
    ],
    complete: true,
    provenance: { origin: 'executed', tool: 'fixture', version: '1' },
  }) satisfies SpdxLocalDefinitionInventory;

const compare = (before: SpdxLocalDefinitionInventory, after: SpdxLocalDefinitionInventory) =>
  compareSpdxLocalDefinitions({ before, after });

describe('SPDX local LicenseRef definition drift', () => {
  it('reports changed content identity for a matched document revision and retained expression', () => {
    const before = base();
    const after = structuredClone(before);
    after.definitions[0] = { ...after.definitions[0]!, contentIdentity: 'sha256:new' };

    const result = compare(before, after);
    expect(result.validatorVersion).toBe(SPDX_LOCAL_DEFINITION_DRIFT_VERSION);
    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.missingDefinitions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.changes).toEqual([
      {
        name: 'widget',
        version: '1.0.0',
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-custom',
        beforeContentIdentity: 'sha256:old',
        afterContentIdentity: 'sha256:new',
        fileReferences: ['src/widget.ts'],
      },
    ]);
  });

  it('attributes drift to both packages sharing the same local LicenseRef definition', () => {
    const before = base();
    before.observations.push({
      name: 'gadget',
      version: '2.0.0',
      expression: 'MIT AND LicenseRef-custom',
      sourceDocument: 'root.spdx',
      fileReferences: ['src/gadget.ts'],
    });
    const after = structuredClone(before);
    after.definitions[0] = { ...after.definitions[0]!, contentIdentity: 'sha256:updated' };

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([
      {
        name: 'gadget',
        version: '2.0.0',
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-custom',
        beforeContentIdentity: 'sha256:old',
        afterContentIdentity: 'sha256:updated',
        fileReferences: ['src/gadget.ts'],
      },
      {
        name: 'widget',
        version: '1.0.0',
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-custom',
        beforeContentIdentity: 'sha256:old',
        afterContentIdentity: 'sha256:updated',
        fileReferences: ['src/widget.ts'],
      },
    ]);
  });

  it('ignores edits to unused local definitions', () => {
    const before = base();
    before.definitions.push({
      sourceDocument: 'root.spdx',
      licenseRef: 'LicenseRef-unused',
      contentIdentity: 'sha256:unused-old',
    });
    const after = structuredClone(before);
    after.definitions[1] = { ...after.definitions[1]!, contentIdentity: 'sha256:unused-new' };

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([]);
    expect(result.missingDefinitions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps identical local LicenseRef names independent across unrelated documents', () => {
    const before = base();
    before.observations.push({
      name: 'other-pkg',
      version: '1.0.0',
      expression: 'LicenseRef-custom',
      sourceDocument: 'other.spdx',
      fileReferences: ['src/other.ts'],
    });
    before.definitions.push({
      sourceDocument: 'other.spdx',
      licenseRef: 'LicenseRef-custom',
      contentIdentity: 'sha256:other-old',
    });
    const after = structuredClone(before);
    after.definitions[1] = { ...after.definitions[1]!, contentIdentity: 'sha256:other-new' };
    after.observations = [...after.observations].reverse();
    after.definitions = [...after.definitions].reverse();

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([
      {
        name: 'other-pkg',
        version: '1.0.0',
        sourceDocument: 'other.spdx',
        licenseRef: 'LicenseRef-custom',
        beforeContentIdentity: 'sha256:other-old',
        afterContentIdentity: 'sha256:other-new',
        fileReferences: ['src/other.ts'],
      },
    ]);
  });

  it('leaves external DocumentRef tokens to the existing module', () => {
    const before = base();
    before.observations[0] = {
      ...before.observations[0]!,
      expression: 'DocumentRef-ext:LicenseRef-custom AND LicenseRef-local',
    };
    before.definitions = [
      {
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-local',
        contentIdentity: 'sha256:local-old',
      },
    ];
    const after = structuredClone(before);
    after.definitions[0] = { ...after.definitions[0]!, contentIdentity: 'sha256:local-new' };

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.missingDefinitions).toEqual([]);
    expect(result.changes).toMatchObject([
      {
        licenseRef: 'LicenseRef-local',
        beforeContentIdentity: 'sha256:local-old',
        afterContentIdentity: 'sha256:local-new',
      },
    ]);

    const externalOnly: SpdxLocalDefinitionInventory = {
      ...base(),
      observations: [
        {
          name: 'ext-pkg',
          version: '1.0.0',
          expression: 'DocumentRef-ext:LicenseRef-custom',
          sourceDocument: 'root.spdx',
          fileReferences: ['src/ext.ts'],
        },
      ],
      definitions: [],
    };
    const extResult = compare(externalOnly, externalOnly);
    expect(extResult.status).toBe('compared');
    expect(extResult.changes).toEqual([]);
    expect(extResult.missingDefinitions).toEqual([]);
    expect(extResult.diagnostics).toEqual([]);
  });

  it('reports duplicate conflicting definitions as inconclusive without reporting a change', () => {
    const before = base();
    before.definitions.push({
      sourceDocument: 'root.spdx',
      licenseRef: 'LicenseRef-custom',
      contentIdentity: 'sha256:conflict',
    });
    const after = base();
    after.definitions[0] = { ...after.definitions[0]!, contentIdentity: 'sha256:new' };

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.changes).toEqual([]);
    expect(result.missingDefinitions).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-definition',
        side: 'before',
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-custom',
        conflicting: true,
      },
    ]);
  });

  it('reports missing definitions separately from changed bindings when coverage is complete', () => {
    const before = base();
    before.observations[0] = {
      ...before.observations[0]!,
      expression: 'LicenseRef-custom AND LicenseRef-missing',
    };
    const after = structuredClone(before);
    after.definitions[0] = { ...after.definitions[0]!, contentIdentity: 'sha256:new' };

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
    expect(result.changes).toMatchObject([
      {
        licenseRef: 'LicenseRef-custom',
        beforeContentIdentity: 'sha256:old',
        afterContentIdentity: 'sha256:new',
      },
    ]);
    expect(result.missingDefinitions).toEqual([
      {
        side: 'before',
        name: 'widget',
        version: '1.0.0',
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-missing',
        fileReferences: ['src/widget.ts'],
      },
      {
        side: 'after',
        name: 'widget',
        version: '1.0.0',
        sourceDocument: 'root.spdx',
        licenseRef: 'LicenseRef-missing',
        fileReferences: ['src/widget.ts'],
      },
    ]);
  });

  it('reports no drift for unchanged content identity after relocation within the same document', () => {
    const before = base();
    before.definitions.push({
      sourceDocument: 'root.spdx',
      licenseRef: 'LicenseRef-second',
      contentIdentity: 'sha256:second',
    });
    const after = structuredClone(before);
    after.observations[0] = {
      ...after.observations[0]!,
      fileReferences: ['src/moved/widget.ts'],
    };
    after.definitions = [...after.definitions].reverse();

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([]);
    expect(result.missingDefinitions).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('marks observations moved to another source document inconclusive', () => {
    const before = base();
    const after = structuredClone(before);
    after.observations[0] = {
      ...after.observations[0]!,
      sourceDocument: 'moved.spdx',
      fileReferences: ['src/moved.ts'],
    };
    after.definitions[0] = {
      ...after.definitions[0]!,
      sourceDocument: 'moved.spdx',
      contentIdentity: 'sha256:old',
    };

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'source-document-changed',
        name: 'widget',
        version: '1.0.0',
        beforeSourceDocument: 'root.spdx',
        afterSourceDocument: 'moved.spdx',
      },
    ]);
  });

  it('treats partial inventories as inconclusive without emitting changes or missing definitions', () => {
    const before = base();
    const after: SpdxLocalDefinitionInventory = {
      ...base(),
      definitions: [],
      complete: false,
    };

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.changes).toEqual([]);
    expect(result.missingDefinitions).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'incomplete-inventory', side: 'after' }]);
  });

  it('only assigns static_tool when both inputs assert executed provenance', () => {
    const before = base();
    const after: SpdxLocalDefinitionInventory = {
      ...base(),
      provenance: { ...base().provenance, origin: 'caller_claimed' },
    };
    expect(compare(before, after).evidenceLevel).toBe('model_inferred');
  });

  it('ignores non-retained expressions and does not emit extra license text fields', () => {
    const before = base();
    const after = structuredClone(before);
    after.observations[0] = { ...after.observations[0]!, expression: 'MIT' };
    after.definitions[0] = { ...after.definitions[0]!, contentIdentity: 'sha256:new' };
    expect(compare(before, after).changes).toEqual([]);

    const withExtraText = base();
    const afterWithExtraText = structuredClone(base());
    (withExtraText.definitions[0] as unknown as Record<string, unknown>).licenseText =
      'secret text';
    afterWithExtraText.definitions[0] = {
      ...afterWithExtraText.definitions[0]!,
      contentIdentity: 'sha256:new',
    };
    (afterWithExtraText.definitions[0] as unknown as Record<string, unknown>).licenseText =
      'new secret text';
    const result = compare(withExtraText, afterWithExtraText);
    expect(JSON.stringify(result)).not.toContain('secret text');
  });

  it('bounds decoded tables and rejects malformed inputs without mutating caller data', () => {
    const data = base();
    const snapshot = structuredClone(data);
    compare(data, data);
    expect(data).toEqual(snapshot);
    expect(() => compare({ ...data, observations: new Array(1) }, data)).toThrow();
    expect(() =>
      compare(
        { ...data, definitions: Array.from({ length: 10_001 }, () => data.definitions[0]!) },
        data,
      ),
    ).toThrow();
    expect(() =>
      compare(
        {
          ...data,
          complete: 'yes' as unknown as boolean,
        },
        data,
      ),
    ).toThrow();
    const badExpr = base();
    badExpr.observations[0] = { ...badExpr.observations[0]!, expression: 'LicenseRef-bad!' };
    const badResult = compare(badExpr, badExpr);
    expect(badResult.status).toBe('inconclusive');
    expect(badResult.diagnostics).toMatchObject([{ code: 'unrecognized-expression' }]);
  });
});
