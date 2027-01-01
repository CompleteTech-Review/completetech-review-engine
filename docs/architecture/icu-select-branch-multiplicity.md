# ICU select branch multiplicity

`compareIcuSelectBranchMultiplicity` is an internal offline check in
`@ctr/evidence` over two already parsed `FormatJsMessageObservation` trees,
following the conventions in `icu-branch-arguments`. It reports
`branch-multiplicity-changed` when the occurrence count of an `(argument, kind)`
pair changes inside a matched ICU `select` branch while the total count of that
pair across the whole message remains unchanged.

Each literal selector and `other` branch is counted separately by argument name
and kind. Branches are matched by selector identity independent of their order
in the source or target message, and ordinary word order inside a branch is
ignored. Diagnostics have `evidenceLevel: 'static_tool'` and include the message
ID, selector path, branch selector, source and target locations, argument name
and kind, per-branch source and target counts, and the unchanged message-wide
total count. Raw translation text is never accepted or returned.

## Scope and limitations

- Only unambiguous `select` structures are compared. Nested `select` nodes are
  matched by their enclosing `select` path.
- Repeated `select` nodes at the same path (`duplicate-select-node`), duplicate
  selector labels within a `select` (`duplicate-select-branch`), and unmatched
  select nodes or branches (`unmatched-select-structure`) emit
  `uncertain-comparison` and mark the result `inconclusive`.
- Plural and `selectordinal` branches are not paired by selector because plural
  categories vary by locale; nested `select` nodes beneath them are not paired.
- Unavailable or unsupported parses emit `syntax-unavailable` or
  `unsupported-syntax` with `status: 'inconclusive'`. A changed message-wide
  argument set emits `uncertain-comparison` (`message-argument-set-changed`).
- When the message-wide total count of an `(argument, kind)` pair changes, this
  helper does not emit `branch-multiplicity-changed` for that pair because total
  count drift is outside the scope of redistribution inside matched branches.
- This helper does not parse ICU syntax, validate selector coverage or CLDR
  rules, evaluate translation quality, or imply runtime tests ran.

## Input bounds

The helper enforces `FORMATJS_PARITY_LIMITS` from `formatjs-placeholder-parity`:
message ID length, file path length, argument name and kind length, selector
length, arguments per node, branches per argument, nesting depth, nodes per
inventory, distinct arguments per message, total characters, and maximum
emitted diagnostics. It also rejects mismatched message IDs, invalid source
locations, sparse arrays, and cyclic object graphs. It performs no I/O and has
no external dependencies.
