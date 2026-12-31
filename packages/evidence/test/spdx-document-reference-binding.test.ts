import { describe, expect, it } from 'vitest';
import {
  compareSpdxDocumentReferenceBindings,
  type SpdxDocumentReferenceInventory,
} from '../src/spdx-document-reference-binding.js';

const base = () =>
  ({
    observations: [
      {
        name: 'widget',
        version: '1',
        expression: 'DocumentRef-ext:LicenseRef-custom',
        sourceDocument: 'root.spdx',
        fileReferences: ['src/a.ts'],
      },
    ],
    bindings: [
      {
        sourceDocument: 'root.spdx',
        documentRef: 'DocumentRef-ext',
        licenseRef: 'LicenseRef-custom',
        namespace: 'urn:old',
        checksumIdentity: 'sha256:old',
      },
    ],
    provenance: { origin: 'executed', tool: 'fixture', version: '1' },
  }) satisfies SpdxDocumentReferenceInventory;
const compare = (before: SpdxDocumentReferenceInventory, after: SpdxDocumentReferenceInventory) =>
  compareSpdxDocumentReferenceBindings({ before, after });

describe('SPDX document reference binding comparison', () => {
  it('reports changed namespace or declared checksum identity for unchanged expressions', () => {
    const before = base();
    const after = structuredClone(before);
    after.bindings[0] = {
      ...after.bindings[0]!,
      namespace: 'urn:new',
      checksumIdentity: 'sha256:new',
    };
    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.changes).toMatchObject([
      { namespaceChanged: true, checksumIdentityChanged: true, fileReferences: ['src/a.ts'] },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('recognizes the SPDX plus suffix on ordinary license identifiers', () => {
    const before = base();
    before.observations[0] = {
      ...before.observations[0]!,
      expression: 'GPL-2.0+ OR DocumentRef-ext:LicenseRef-custom',
    };
    const after = structuredClone(before);
    after.bindings[0] = { ...after.bindings[0]!, namespace: 'urn:new' };

    const result = compare(before, after);
    expect(result.status).toBe('compared');
    expect(result.changes).toMatchObject([{ namespaceChanged: true }]);
  });

  it('marks unrecognized expressions containing DocumentRef inconclusive', () => {
    const before = base();
    before.observations[0] = {
      ...before.observations[0]!,
      expression: 'DocumentRef-ext:LicenseRef-custom AND (MIT ???)',
    };
    const after = structuredClone(before);
    after.bindings[0] = { ...after.bindings[0]!, namespace: 'urn:new' };

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toMatchObject([{ code: 'unrecognized-expression' }]);
  });

  it('is deterministic under table reordering and source scoped alias reuse', () => {
    const before = base();
    const after = structuredClone(before);
    before.observations.push({
      ...before.observations[0]!,
      name: 'other',
      sourceDocument: 'other.spdx',
      fileReferences: ['src/b.ts'],
    });
    after.observations = [...before.observations].reverse();
    before.bindings.push({
      ...before.bindings[0]!,
      sourceDocument: 'other.spdx',
      namespace: 'urn:other',
    });
    after.bindings = [...before.bindings].reverse();
    after.bindings[0] = { ...after.bindings[0]!, namespace: 'urn:changed' };
    expect(
      compare(before, after).changes.map((change) => [change.name, change.sourceDocument]),
    ).toEqual([['other', 'other.spdx']]);
  });

  it('ignores changed unused bindings and unchanged checksums and namespaces', () => {
    const before = base();
    const after = structuredClone(before);
    before.bindings.push({
      sourceDocument: 'root.spdx',
      documentRef: 'DocumentRef-unused',
      licenseRef: 'LicenseRef-unused',
      namespace: 'urn:a',
      checksumIdentity: 'one',
    });
    after.bindings.push({ ...before.bindings[1]! });
    after.bindings[0] = { ...after.bindings[0]!, namespace: 'urn:old' };
    after.bindings[1] = { ...after.bindings[1]!, namespace: 'urn:b', checksumIdentity: 'two' };
    expect(compare(before, after).changes).toEqual([]);
  });

  it('marks duplicate and unresolved relevant bindings inconclusive', () => {
    const before = base();
    const after = structuredClone(before);
    after.bindings = [];
    before.bindings.push(before.bindings[0]!);
    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'ambiguous-binding',
      'unresolved-binding',
    ]);
    expect(result.changes).toEqual([]);
  });

  it('does not compare changed expressions and treats partial inventories as inconclusive', () => {
    const before = base();
    const after = structuredClone(before);
    after.observations[0] = { ...after.observations[0]!, expression: 'MIT' };
    after.bindings = [];
    expect(compare(before, after).changes).toEqual([]);
    after.observations[0] = { ...before.observations[0]! };
    expect(compare(before, after).diagnostics).toMatchObject([{ code: 'unresolved-binding' }]);
  });

  it('marks unchanged expressions moved to another source document inconclusive', () => {
    const before = base();
    const after = structuredClone(before);
    after.observations[0] = {
      ...after.observations[0]!,
      sourceDocument: 'other.spdx',
      fileReferences: ['src/b.ts'],
    };
    after.bindings[0] = {
      ...after.bindings[0]!,
      sourceDocument: 'other.spdx',
      namespace: 'urn:new',
    };

    const result = compare(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'source-document-changed',
        name: 'widget',
        version: '1',
        beforeSourceDocument: 'root.spdx',
        afterSourceDocument: 'other.spdx',
      },
    ]);
  });

  it('only assigns static_tool when both inputs assert executed provenance', () => {
    const before = base();
    const after: SpdxDocumentReferenceInventory = {
      ...base(),
      provenance: { ...base().provenance, origin: 'caller_claimed' },
    };
    expect(compare(before, after).evidenceLevel).toBe('model_inferred');
  });

  it('bounds decoded tables and rejects malformed records without mutation', () => {
    const data = base();
    const before = structuredClone(data);
    compare(data, data);
    expect(data).toEqual(before);
    expect(() => compare({ ...data, observations: new Array(1) }, data)).toThrow();
    expect(() =>
      compare({ ...data, bindings: Array.from({ length: 10_001 }, () => data.bindings[0]!) }, data),
    ).toThrow();
    expect(() =>
      compare(
        { ...data, observations: [{ ...data.observations[0]!, expression: 'DocumentRef-bad' }] },
        data,
      ),
    ).not.toThrow();
  });
});
