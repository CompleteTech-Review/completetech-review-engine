# ICU plural number substitution branch scope

`compareIcuBranchNumberSignScope` is an internal offline helper over caller-normalized parser observations. It compares only offsets supplied for parser-identified ICU pound tokens. Literal `#` characters are not represented as tokens and therefore do not count. The helper neither parses messages nor infers locale plural categories.

Each token offset is attached to its owning plural or ordinal plural branch. The helper aligns the same plural argument owner and exact branch selector, including the full enclosing select path. It reports branch count differences only when the total token count across the aligned branches for that plural owner is preserved. Repeated tokens remain separate offsets; selector order does not matter. Duplicate identities, changed totals, changed owners and unmatched branch structures remain uncertain. Categories that exist on only one side are not paired based on locale rules.

Inputs are bounded by the shared FormatJS parity limits: 5,000 messages per inventory, 1,000 arguments per node, 64 branches per argument, nesting depth 16, 50,000 nodes, 1,000,000 text characters, and 20,000 output diagnostics. Each plural branch accepts at most 1,000 parser token offsets. Offsets must be non-negative safe integers. Results include only message locations, selector paths, selectors, counts and token offsets; raw translations are not accepted or returned.

The result is capped at `static_tool` evidence. It makes no claim that parsing, tests, runtime behavior or locale validation ran. The helper is not exported from the package entry point.
