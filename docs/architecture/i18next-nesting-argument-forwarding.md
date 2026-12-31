# i18next nesting argument forwarding

`compareI18nextNestingArgumentForwarding({ base, head })` checks for a lost
source behind a still-present interpolation option. For example, suppose
`page` supplies `account` as `summary.user`, and `summary` forwards `user` as
`welcome.name`. Removing the first binding leaves the final call looking
unchanged. The witness for `missing-binding` shows where the chain stops.

| Catalog key | Base argument | Head argument |
| ----------- | ------------- | ------------- |
| page        | account       | null          |
| summary     | user          | user          |
| welcome     | name          | name          |

## Caller contract

Supply normalized observations from a trusted static parser for each revision.

- `roots` declares entry keys and the complete set of supplied input names.
- `requirements` declares each required placeholder once per key.
- `edges` specifies resolved `from` and `to` keys and a stable `callId` unique
  within the caller. Two calls to the same target need distinct IDs.
- Static `options.arguments` maps each callee name to
  `{ kind: 'forward', source }` in the caller or `{ kind: 'literal' }`.
  Omission means absence. Use `options: { kind: 'dynamic' }` for an unknown
  map. Do not put translations or literal values into identifiers.

Keys match by exact locale, namespace and array of key path segments. The
comparison follows only shared roots and paths with matching call IDs and
targets, then checks names required in both revisions. It visits each caller
path independently. Roots, call IDs and requirements are sorted before traversal.

The helper traces each name back until it reaches a supplied root input, a
literal, a missing binding or an unknown map. A null argument in a witness
means that the trace stopped before reaching that key. `newlyBroken` requires
a supplied base and a head that still passes the leaf option but lacks an
intermediate binding or root input. Directly dropped leaf options, pre-existing
gaps, unmatched calls and root-only placeholders are outside this comparison.

A dynamic map reached by either trace makes that check `inconclusive`. A literal
can end the trace before an upstream dynamic map. Revisiting an active key
stops that branch with a cycle witness. Other branches remain checkable.

## Limits

`I18NEXT_NESTING_ARGUMENT_FORWARDING_LIMITS` bounds each revision to 2,000
roots, 10,000 requirements, 20,000 edges, 64 inputs per root, 64 arguments per
call and 50,000 bindings in total. Paths have at most 32 segments. Labels have
at most 256 UTF-16 code units each and two million in total per revision.
Malformed inputs and duplicate declarations throw.

After 32 calls, further matched calls yield an inconclusive prefix of at most
33 keys. The comparison counts repeated visits to edges and requirements
against a shared 50,000 item budget. It permits 2,000 diagnostics and two
million UTF-16 code units of serialized witnesses in total. Exceeding a hard
budget throws without returning partial results.

This internal helper returns only `static_tool` evidence. It omits translation
and literal values. It does not parse messages, infer implicit forwarding,
check interpolation formatting, resolve runtime fallbacks or execute i18next.
The caller remains responsible for provenance, completeness and resolution.
No sandbox, CI or runtime result is implied.
