# Offline OpenAPI server variable removal comparator

`compareOpenApiServerVariableRemovals` compares retained normalized OpenAPI
server URL template entries to detect variables whose declarations disappear
while placeholder references remain.

## Matching and scope binding

- Entries are matched strictly by caller-supplied `(scope, serverId)` identity.
- Supported scopes are document root (`document`), path item (`path` with
  `path`), and operation (`operation` with `path` and lowercase HTTP `method`).
- A server declared at one scope or under a different `serverId` never masks a
  missing declaration on another server.
- Placeholder tokens are taken exclusively from normalized `tokens` inputs
  (`{ name, start, end }`); repeated tokens are preserved and reported together
  with sorted occurrence spans and `occurrenceCount`.

## Distinctions

For each retained `(scope, serverId)`, a `server-variable-declaration-removed`
diagnostic is emitted only when a variable was declared in `before`, is no
longer declared in `after`, and is still referenced in `after.tokens`.

- Declaration removed together with its placeholder: not reported.
- Unchanged missing declaration (absent before and after): not reported.
- Correctly renamed pair (declaration and placeholder both renamed): not
  reported.
- Partially renamed pair (declaration renamed, old placeholder kept): reported.
- Same variable declared on a different server or scope: still reported on the
  affected server.

## Limits and evidence

- Default value and allowed choice (`enum`) comparisons are kept separate; this
  module accepts declared variable names only and rejects extra fields such as
  `defaults` or `allowedChoices` as `inconclusive`.
- Incomplete inventories (`incomplete`, `omitted`, or `parse_failed`) return
  `status: 'incomplete'` with `unavailable` listing affected sides and zero
  diagnostics.
- Traversal bounds mirror adjacent OpenAPI evidence helpers (20,000 nodes, depth
  12, string length 512, 1,000 keys/elements, acyclic plain JSON graphs).
  Malformed or oversized inputs throw `invalid or oversized input`; invalid
  inventory structures return `inconclusive`.
- Source attribution sets `evidenceLevel` to `model_inferred` when
  `source.origin` is `model_inferred`, otherwise `static_tool`. `evidenceCeiling`
  remains `static_tool`.
- No endpoints are resolved or contacted, no new tools are registered, and
  public package exports in `packages/evidence/src/index.ts` are unchanged.

## Rollback

Remove `packages/evidence/src/openapi-server-variable-removal.ts`,
`packages/evidence/test/openapi-server-variable-removal.test.ts`,
`docs/architecture/openapi-server-variable-removal.md`, and
`.changeset/openapi-server-variable-removal.md`. Because nothing is wired into
public exports, workflows, or tool packs, no runtime migration is required.
