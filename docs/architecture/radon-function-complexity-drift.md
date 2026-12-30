# Radon function complexity drift

`compareRadonFunctionComplexity` compares caller-decoded Radon function and
method observations across two revisions. The existing Radon projector validates
each report's bounded file inventory, spans, scores and tool version. The caller
then supplies explicit before/after span correspondence and a stable identity for
each matched function. Full spans, names and paths identify observations, so
nested methods with the same name remain distinct when their spans differ.

Only identical Radon versions are comparable. Measured pairs report signed
`after - before` changes independently; reductions elsewhere do not cancel an
increase, and an unchanged high score has zero drift. New or missing functions
retain a null change rather than treating absence as score zero. Parsing failures
or functions omitted from correspondence make the result `incomplete`; only a
complete mapping of measured reports receives `static_tool` evidence.
Conflicting, duplicate or unresolved correspondence is rejected. Results are
bounded and sorted by caller identity.

This helper does not parse Python, run Radon, authenticate either report, infer
function identity, or select a severity threshold. The caller must authenticate
report provenance and establish correspondence and report completeness. A
`static_tool` level is an evidence ceiling for these normalized inputs, not proof
that Radon ran. Tool configuration beyond the Radon version is not compared.
