# ICU select unreachable literals

`compareIcuSelectUnreachableLiterals` checks bounded, already parsed FormatJS
observations against finite string domains supplied independently by the caller.
A domain is keyed by message ID and argument name; diagnostics also carry the
complete selector path, so identical argument names in nested or sibling branches
remain distinguishable. The result retains the target locale and message identity.

For matched ordinary `select` nodes, a target branch label outside the closed domain
is reported as unreachable. When the source has an explicit in-domain branch and
the target removes it while retaining `other`, the checker reports that the literal
falls through to `other`. A target with `other` alone is valid when the source did
not specialize that literal. New values in a supplied finite domain are accepted;
they are not called translation regressions without an explicit source branch.

Missing, open, or multiply mapped domains and ambiguous select paths produce an
inconclusive result. Plural and ordinal selector rules are outside this check; their
branch labels are traversed only to find nested ordinary selects. Inputs must be
caller-parsed trees. This helper does not parse ICU text, infer domains, apply CLDR
rules, check runtime behavior, or assess translation quality. It is offline and
reports `static_tool` evidence only, with resource bounds and deterministic ordering.
