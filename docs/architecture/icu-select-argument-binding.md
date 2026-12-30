# ICU select argument binding

`compareIcuSelectArgumentBinding` is an internal, deterministic check over bounded,
already parsed FormatJS observations. It reports when structurally corresponding
ordinary ICU `select` nodes preserve their branch labels but change the argument
name that controls the select. Correspondence uses enclosing branch scope and the
sorted set of branch labels, so ordinary prose and independent sibling order do not
affect matching. Repeated equivalent select nodes are ambiguous and make the result
inconclusive. Evidence contains the message key, locale, source locations and a
bounded structural branch path; it never contains message text.

The helper reuses `FORMATJS_PARITY_LIMITS` and does not parse ICU text, infer
translation intent, or validate plural categories. Quoted braces are therefore
handled by the upstream parser and do not appear in this helper's input. Missing
`other` branches are reported. Results are `static_tool` evidence only; callers
must provide trustworthy parsed observations and completeness information.
