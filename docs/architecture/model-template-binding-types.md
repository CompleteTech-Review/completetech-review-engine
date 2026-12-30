# Model template binding type comparison

`compareModelTemplateBindingTypes` extends offline ModelGuard prompt review beyond missing variable names by comparing caller-normalized variable type declarations and matching caller invocation bindings across two revisions.

## Matching and semantics

- Declarations are identified by `(templateId, name)` with a required `source` reference (`file`, `line`).
- Caller invocations are identified by `(templateId, invocationId)` with a required `source` reference and a list of variable bindings.
- Reused variable names are scoped by `templateId`, and multiple callers of the same template are compared independently by `invocationId`.
- Supported primitive types are `string`, `number`, `boolean`, and `null`.
- For retained variables on retained invocations, the comparator reports `new-incompatible-binding-type` when a binding is incompatible in the new revision after being compatible in the previous revision (including an optional variable that was omitted before and is now bound with an incompatible type).
- Optional omitted values remain compatible. Pre-existing mismatches and fixed bindings do not produce findings.

## Inconclusive conditions and bounds

The comparator returns one fixed `inconclusive` diagnostic with `evidenceLevel: 'model_inferred'` when either snapshot is malformed, contains extra properties, uses sparse arrays, exceeds size limits, or contains:

- incomplete snapshots, declarations, invocations, or binding entries;
- dynamic binding maps (`dynamic: true`);
- implicit coercion (`coerced: true`);
- unsupported types or unions (anything outside `string`, `number`, `boolean`, `null`);
- duplicate declarations, invocations, or binding entries;
- invocations referencing undeclared `templateId` values.

Inputs are bounded to 10,000 declarations, 2,000 invocations, 500 bindings per invocation, 128-character identifiers, and 256-character file paths. Diagnostics contain only identifiers, primitive types, file references, and `evidenceLevel: 'model_inferred'`, sorted deterministically by template, invocation, and variable name.

## Non-goals

This module does not render prompts, call model providers, validate model output schemas, parse source code, or authenticate that supplied snapshots correspond to a revision. All outputs remain `model_inferred`.
