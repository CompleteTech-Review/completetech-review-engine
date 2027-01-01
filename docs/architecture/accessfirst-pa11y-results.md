# AccessFirst Pa11y result evaluation

`evaluateAccessFirstPa11yResults` adapts already normalized Pa11y outcomes to
`evaluateAccessFirstCi`. It takes the trusted execution provenance separately
from the normalized report, and rejects a provenance snapshot whose installation,
repository or head does not match the evaluation scope. A page can contribute only
when it is named in the attested execution and exactly matches the finding page.

Rule mappings are caller supplied and apply only when their runner revision equals
the attested revision. A runner code with more than one mapped rule is ambiguous
and is ignored. Reproduction requires a complete failed error on the exact page,
the uniquely mapped finding rule and the exact target. Warnings, notices, passed
checks, incomplete results and unmapped codes do not establish reproduction.
Duplicate selectors on other pages remain separate observations, and distinct
rules on one target do not match one another.

The adapter forwards only the normalized identity and test provenance required by
the core evaluator. It does not return HTML context, page addresses or report
messages. Empty evidence card and summary text comes from the shared evaluator.
This pure helper does not authenticate the execution attestation, discover CI
artifacts, or change evidence policy; the caller must obtain provenance from a
trusted boundary. Fixtures and evaluation are offline and synthetic.
