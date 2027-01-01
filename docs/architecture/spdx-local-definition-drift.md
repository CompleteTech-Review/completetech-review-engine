# SPDX local LicenseRef definition drift

`compareSpdxLocalDefinitions` compares caller-decoded, document-local `LicenseRef-*` extracted license definitions for matched document revisions and exact unchanged package license expressions. For each referenced local `LicenseRef` it compares the caller-supplied opaque `contentIdentity` value and reports changed bindings separately from missing definitions when both inventories declare complete coverage. Identical local `LicenseRef` names in different source documents are tracked independently. Unused local definition edits do not affect the result, and external `DocumentRef-*:LicenseRef-*` tokens are ignored so they remain handled by `compareSpdxDocumentReferenceBindings`.

The caller supplies observations (`name`, `version`, exact expression, source document and affected file references), definition rows (`sourceDocument`, `licenseRef`, `contentIdentity`), a `complete` boolean indicating whether inventory coverage is complete, and the provenance shape used by `license-expression-normalization.ts`. No license text is accepted, stored, or emitted, and no legal judgments are made. When either side marks `complete: false`, the result is `inconclusive` with an `incomplete-inventory` diagnostic and neither `changes` nor `missingDefinitions` is emitted. Duplicate observations, duplicate relevant definitions (with a `conflicting` flag when their content identities differ), observations that move between source documents (`source-document-changed`), and unrecognized expressions containing local `LicenseRef-` tokens produce `inconclusive` diagnostics. Unchanged content identities after reordering definitions or relocating file references within the same document produce no drift.

Decoded inputs are bounded to 2,000 observations, 10,000 definitions, 1,024 UTF-16 units for names, versions, source documents, file references and `contentIdentity` values, 8,192 for expressions, 2,000 file references per observation, and one million aggregate units. Malformed outer records, missing `complete` booleans, and over-limit values throw without mutating inputs.

## Limitations

- The helper is offline and trusts caller-supplied `contentIdentity`, `complete`, `sourceDocument`, file attribution, and `provenance` values; it does not parse SPDX files, fetch documents, hash license text, verify cryptographic digests, or certify compliance.
- `static_tool` is returned only when both caller provenance records assert `executed`; that assertion is not verified here.
- Changed package expressions and cross-document moves of a package observation are outside this comparison.
- The helper is internal and does not register tools or alter package exports, runtime execution, UI, or policy.

## Rollback

Because the module is internal and unexported, rollback is removing `packages/evidence/src/spdx-local-definition-drift.ts`, `packages/evidence/test/spdx-local-definition-drift.test.ts`, this note, and `.changeset/spdx-local-definition-drift.md` in a single revert commit.
